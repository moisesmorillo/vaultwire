import { revisionLogicalPayloadBytes } from "@worker/infrastructure/sqlite/capacity";
import { SqliteReadStore } from "@worker/infrastructure/sqlite/reads";
import { SqliteRetentionStore } from "@worker/infrastructure/sqlite/retention";
import { withTextStore } from "@worker/test-fixtures/text-files";
import { describe, expect, it } from "vitest";
import {
	NATIVE_READ_CONTEXT,
	NATIVE_READ_EPOCH,
	seedReadChange,
	withNativeReadFixture,
} from "./fixtures/reads";

/** Milliseconds in one day for the retention and feed cutoffs. */
const DAY = 24 * 60 * 60 * 1000;
/** Fixed clock of each test. */
const NOW = 40 * DAY;
/** Row count of each seeded table. It is far above the row bound that each test asserts. */
const MANY = 400;

/** One statement that a store sent to SQLite, with its bound values. */
type Statement = { query: string; params: unknown[] };

/** Make a Drizzle logger that keeps each statement of a store with its bound values. */
function recorder(statements: Statement[]) {
	return {
		/** Keep one statement. */
		logQuery: (query: string, params: unknown[]) => {
			statements.push({ query, params });
		},
	};
}

/** Return the SQLite query plan of one recorded statement as its detail lines. */
function queryPlan(
	storage: DurableObjectStorage,
	statement: Statement,
): string[] {
	return storage.sql
		.exec<{ detail: string }>(
			`EXPLAIN QUERY PLAN ${statement.query}`,
			...(statement.params as never[]),
		)
		.toArray()
		.map((row) => row.detail);
}

/** Run one recorded statement again and return the count of rows that SQLite read for it. */
function rowsRead(storage: DurableObjectStorage, statement: Statement): number {
	const cursor = storage.sql.exec(
		statement.query,
		...(statement.params as never[]),
	);
	cursor.toArray();
	return cursor.rowsRead;
}

/** Insert one text revision and return its logical payload bytes for the history counters. */
function insertRevision(
	storage: DurableObjectStorage,
	path: string,
	at: number,
): number {
	storage.sql.exec(
		"INSERT INTO revisions(path,rev,hash,size,kind,content,deleted,origin,at) VALUES (?, 1, 'hash', 4, 'text', 'text', 0, 'test', ?)",
		path,
		at,
	);
	return revisionLogicalPayloadBytes({
		path,
		rev: 1,
		hash: "hash",
		size: 4,
		kind: "text",
		content: "text",
		blobHash: null,
		deleted: 0,
		origin: "test",
		at,
	});
}

describe("history reads whose work must not grow with the database", () => {
	it("selects a pressure retention batch by the age index and finds each pin by its identity", async () => {
		await withTextStore(async ({ storage }) => {
			let bytes = 0;
			// Many young revisions and many pins of other revisions: none is eligible.
			for (let index = 0; index < MANY; index += 1) {
				bytes += insertRevision(storage, `young/${index}.md`, NOW - DAY);
				storage.sql.exec(
					"INSERT INTO export_pins(export_id,path,rev) VALUES ('export-1', ?, 1)",
					`young/${index}.md`,
				);
			}
			bytes += insertRevision(storage, "old/free.md", NOW - 20 * DAY);
			bytes += insertRevision(storage, "old/pinned.md", NOW - 21 * DAY);
			storage.sql.exec(
				"INSERT INTO export_pins(export_id,path,rev) VALUES ('export-1', 'old/pinned.md', 1)",
			);
			storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key IN ('history_revisions_bytes', 'history_pressure_bytes')",
				String(bytes),
			);
			const statements: Statement[] = [];
			const retention = new SqliteRetentionStore(
				storage,
				{ historyPressureLimitBytes: 0 },
				recorder(statements),
			);

			expect(retention.runBatch(NOW)).toEqual({
				more: false,
				historyReduced: true,
			});

			expect(
				storage.sql
					.exec("SELECT path FROM revisions WHERE path LIKE 'old/%'")
					.toArray(),
			).toEqual([{ path: "old/pinned.md" }]);
			const selections = statements.filter(
				({ query }) =>
					/^select .* from "revisions"/.test(query) &&
					query.includes('"export_pins"'),
			);
			// The ordered batch selection and the checks for more work, for both revision categories.
			expect(selections.length).toBeGreaterThanOrEqual(3);
			expect(selections.some(({ query }) => query.includes("order by"))).toBe(
				true,
			);
			for (const selection of selections) {
				const plan = queryPlan(storage, selection);
				expect(plan).toEqual([
					"SEARCH revisions USING COVERING INDEX revisions_at (at<?)",
					...(selection.query.includes("FROM meta")
						? [
								"SCALAR SUBQUERY 2",
								"SEARCH meta USING INDEX sqlite_autoindex_meta_1 (key=?)",
							]
						: []),
					"CORRELATED SCALAR SUBQUERY 1",
					"SEARCH export_pins USING COVERING INDEX export_pins_revision (path=? AND rev=?)",
				]);
				// Two old revisions and one pin entry for each, not the 400 young rows or 401 pins.
				expect(rowsRead(storage, selection)).toBeLessThanOrEqual(8);
			}
		});
	});

	it("finds the feed expiry boundary without a read of the retained changes", async () => {
		await withNativeReadFixture(
			async ({ storage, admissions, authorizeRead, setNow }) => {
				setNow(NOW);
				const cutoff = NOW - 30 * DAY;
				seedReadChange(storage, { seq: 1, at: cutoff - 2 });
				seedReadChange(storage, { seq: 2, at: cutoff - 1 });
				for (let seq = 3; seq <= MANY; seq += 1)
					seedReadChange(storage, { seq, at: cutoff + seq });
				storage.sql.exec(
					"UPDATE meta SET value = ? WHERE key = 'head_seq'",
					String(MANY),
				);
				const statements: Statement[] = [];
				const reads = new SqliteReadStore(storage, admissions, {
					now: () => NOW,
					logger: recorder(statements),
				});

				const result = await reads.readBatch(
					NATIVE_READ_CONTEXT,
					{
						collection: "changes",
						epoch: NATIVE_READ_EPOCH,
						head_seq: MANY,
						after_seq: MANY - 1,
						limit: 64,
					},
					await authorizeRead(),
				);

				expect(result).toMatchObject({ rows: [{ seq: MANY }] });
				const boundary = statements.filter(
					({ query }) =>
						query.includes('from "changes"') && !query.includes('"hash"'),
				);
				expect(
					boundary.map((statement) => queryPlan(storage, statement)),
				).toEqual([
					["SEARCH changes USING COVERING INDEX changes_at (at<?)"],
					["SCAN changes"],
				]);
				// The scan follows the sequence order and stops at the first retained row: it reads
				// the two expired rows and one retained row, not the 398 retained rows.
				for (const statement of boundary)
					expect(rowsRead(storage, statement)).toBeLessThanOrEqual(4);
			},
		);
	});
});
