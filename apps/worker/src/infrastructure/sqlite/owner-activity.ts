/**
 * SQLite read of the owner activity feed in one Vault Durable Object. It reads `changes`,
 * `revisions`, `client_generations` and one `meta` counter, and writes nothing.
 *
 * Cost: `changes` has one index, its `seq` primary key, and the read needs no other. Each page
 * examines one descending `seq` range of at most {@link OWNER_ACTIVITY_SCAN_ROWS} rows, and the
 * two joins use the primary keys of `revisions` and `client_generations` for the returned rows
 * only. `test/vault-owner-activity.test.ts` measures the rows read on 100,000 feed rows.
 * @packageDocumentation
 */
import type { OwnerActivityPageRequest } from "@vaultwire/protocol";
import type {
	ActivityChangeRow,
	ActivityRevision,
	ActivityRows,
	OwnerActivityStore,
} from "@worker/application/owner-activity";

/**
 * Largest count of feed rows that one page request examines. A filter that matches few rows makes
 * the read examine each row of the range, so this bound is the cost of one request on a feed of
 * any size. An older match stays reachable through the cursor of the page.
 */
export const OWNER_ACTIVITY_SCAN_ROWS = 20_000;

/** Columns of one feed row with its revision and its client, in SQLite names. */
const CHANGE_COLUMNS = `c.seq, c.at, c.op, c.path, c.rev, c.from_path, c.from_rev, c.origin,
	r.size, r.kind, g.name AS client_name, g.kind AS client_kind`;

/** Joins from one feed row to its own revision and to the registry row of its origin. */
const CHANGE_JOINS = `LEFT JOIN revisions r ON r.path = c.path AND r.rev = c.rev
	LEFT JOIN client_generations g ON g.client_id = c.origin`;

/**
 * Condition for a change in one folder. Its one binding is the folder with a final slash. It
 * compares the start of the path, and of the earlier path of a rename, as plain text. Each `?`
 * takes the same value. No `LIKE`: a Durable Object refuses a `LIKE` pattern above 50 bytes.
 * SQLite `lower` folds only the letters A to Z.
 */
const FOLDER_MATCH = `(substr(lower(c.path), 1, length(?)) = lower(?)
	OR substr(lower(c.from_path), 1, length(?)) = lower(?))`;

/** Count of bindings of {@link FOLDER_MATCH}, each with the same value. */
const FOLDER_BINDINGS = 4;

/**
 * Condition for a change whose path, or whose earlier path, contains one text. Its bindings hold
 * the text, matched as plain text with the case rule of {@link FOLDER_MATCH}.
 */
const TEXT_MATCH = `(instr(lower(c.path), lower(?)) > 0
	OR instr(lower(c.from_path), lower(?)) > 0)`;

/** Count of bindings of {@link TEXT_MATCH}, each with the same value. */
const TEXT_BINDINGS = 2;

/** One joined feed row as SQLite returns it. */
type ChangeRecord = {
	seq: number;
	at: number;
	op: string;
	path: string;
	rev: number;
	from_path: string | null;
	from_rev: number | null;
	origin: string;
	size: number | null;
	kind: string | null;
	client_name: string | null;
	client_kind: string | null;
};

/** One revision row with its text byte count, as SQLite returns it. */
type RevisionRecord = {
	hash: string;
	kind: string;
	deleted: number;
	text_bytes: number | null;
	content: string | null;
};

/** Read-only owner activity storage over the native SQLite of one Vault. */
export class SqliteOwnerActivity implements OwnerActivityStore {
	/**
	 * Bind the read to the Vault storage. It reads and writes nothing at construction.
	 *
	 * @param storage - Native storage of the Vault. The current schema must be ready.
	 */
	constructor(private readonly storage: DurableObjectStorage) {}

	/**
	 * Read the matching rows of one `seq` range, newest first. Without `request.after`, the range
	 * ends below `request.before`, or at the head, and holds at most
	 * {@link OWNER_ACTIVITY_SCAN_ROWS} sequences. When the range has more matches than
	 * `request.limit`, the older cursor is the last returned sequence. Otherwise it is the lower
	 * bound of the range, or `null` when no older row exists. The newer cursor is the sequence
	 * below the range end, or `null` when the range ends at the head. With `request.after`, see
	 * {@link SqliteOwnerActivity.newer}. The folder and path filters match plain text, ignore the
	 * case of the letters A to Z only, and also match the earlier path of a rename.
	 */
	page(request: OwnerActivityPageRequest): ActivityRows {
		const sql = this.storage.sql;
		const head =
			sql
				.exec<{ head: number | null }>("SELECT MAX(seq) AS head FROM changes")
				.one().head ?? 0;
		const filter = filterOf(request);
		const pruned =
			Number(
				sql
					.exec<{ value: string }>(
						"SELECT value FROM meta WHERE key = 'retention_pruned_feed_seq'",
					)
					.toArray()[0]?.value ?? "0",
			) > 0;
		if (request.after !== undefined)
			return this.newer(request.after, request.limit, head, filter, pruned);
		const upper = Math.min(request.before ?? head + 1, head + 1);
		const lower = Math.max(upper - OWNER_ACTIVITY_SCAN_ROWS, 1);
		const records = sql
			.exec<ChangeRecord>(
				`SELECT ${CHANGE_COLUMNS} FROM changes c ${CHANGE_JOINS}
				WHERE ${["c.seq < ?", "c.seq >= ?", ...filter.conditions].join(" AND ")}
				ORDER BY c.seq DESC LIMIT ?`,
				upper,
				lower,
				...filter.bindings,
				request.limit + 1,
			)
			.toArray();
		// A row at the head exists, so a range that ends below the head has newer rows.
		const nextAfter = upper <= head && upper > 1 ? upper - 1 : null;
		if (records.length > request.limit) {
			const rows = records.slice(0, request.limit).map(rowOf);
			return { rows, nextBefore: rows.at(-1)?.seq ?? null, nextAfter, pruned };
		}
		const older =
			sql.exec("SELECT 1 FROM changes WHERE seq < ? LIMIT 1", lower).toArray()
				.length > 0;
		return {
			rows: records.map(rowOf),
			nextBefore: older ? lower : null,
			nextAfter,
			pruned,
		};
	}

	/**
	 * Read the oldest matching rows above the cursor `after`, newest first. The range starts
	 * above `after` and holds at most {@link OWNER_ACTIVITY_SCAN_ROWS} sequences, up to `head`.
	 * When the range has more matches than `limit`, the newer cursor is the newest returned
	 * sequence. Otherwise it is the upper bound of the range, or `null` when the range reached the
	 * head. The older cursor is the sequence above `after`, or the sequence above the head for
	 * a cursor above the head. It is `null` when no row exists at `after` or below it.
	 */
	private newer(
		after: number,
		limit: number,
		head: number,
		filter: ActivityFilter,
		pruned: boolean,
	): ActivityRows {
		const sql = this.storage.sql;
		const upper = Math.min(after + OWNER_ACTIVITY_SCAN_ROWS, head);
		const records =
			upper <= after
				? []
				: sql
						.exec<ChangeRecord>(
							`SELECT ${CHANGE_COLUMNS} FROM changes c ${CHANGE_JOINS}
							WHERE ${["c.seq > ?", "c.seq <= ?", ...filter.conditions].join(" AND ")}
							ORDER BY c.seq ASC LIMIT ?`,
							after,
							upper,
							...filter.bindings,
							limit + 1,
						)
						.toArray();
		const older =
			sql.exec("SELECT 1 FROM changes WHERE seq <= ? LIMIT 1", after).toArray()
				.length > 0;
		// The cursor can be above the head, up to the largest safe integer. The way back then
		// starts at the head, so the cursor that the page gives is a sequence of the contract.
		const nextBefore = older ? Math.min(after, head) + 1 : null;
		if (records.length > limit) {
			const rows = records.slice(0, limit).reverse().map(rowOf);
			return { rows, nextBefore, nextAfter: rows[0]?.seq ?? null, pruned };
		}
		return {
			rows: records.reverse().map(rowOf),
			nextBefore,
			nextAfter: upper > after && upper < head ? upper : null,
			pruned,
		};
	}

	/** Read the feed row at `seq` with its revision and client facts, or `null` when absent. */
	change(seq: number): ActivityChangeRow | null {
		const record = this.storage.sql
			.exec<ChangeRecord>(
				`SELECT ${CHANGE_COLUMNS} FROM changes c ${CHANGE_JOINS} WHERE c.seq = ?`,
				seq,
			)
			.toArray()[0];
		return record ? rowOf(record) : null;
	}

	/**
	 * Read the facts of one revision, or `null` when no such row exists. SQLite counts the UTF-8
	 * bytes of the inline text and returns the text only at `maxTextBytes` or below, so a larger
	 * text never enters the Worker memory.
	 */
	revision(
		path: string,
		rev: number,
		maxTextBytes: number,
	): ActivityRevision | null {
		const record = this.storage.sql
			.exec<RevisionRecord>(
				`SELECT hash, kind, deleted, LENGTH(CAST(content AS BLOB)) AS text_bytes,
					CASE WHEN LENGTH(CAST(content AS BLOB)) <= ? THEN content END AS content
				FROM revisions WHERE path = ? AND rev = ?`,
				maxTextBytes,
				path,
				rev,
			)
			.toArray()[0];
		if (!record) return null;
		return {
			hash: record.hash,
			kind: record.kind,
			deleted: record.deleted !== 0,
			textBytes: record.text_bytes,
			text: record.content,
		};
	}
}

/** The filter conditions of one page request, with the bindings of their `?` marks. */
interface ActivityFilter {
	/** SQL conditions on the feed row `c`. Empty for a request without a filter. */
	conditions: string[];
	/** Values of the `?` marks of `conditions`, in order. */
	bindings: string[];
}

/**
 * Give the conditions of the client, folder and path filters of a request. A folder filter
 * loses its final slashes, and a folder of slashes only is no filter.
 */
function filterOf(request: OwnerActivityPageRequest): ActivityFilter {
	const conditions: string[] = [];
	const bindings: string[] = [];
	if (request.client !== undefined) {
		conditions.push("c.origin = ?");
		bindings.push(request.client);
	}
	const folder = request.path_prefix?.replace(/\/+$/, "");
	if (folder) {
		conditions.push(FOLDER_MATCH);
		bindings.push(...Array<string>(FOLDER_BINDINGS).fill(`${folder}/`));
	}
	if (request.query !== undefined) {
		conditions.push(TEXT_MATCH);
		bindings.push(...Array<string>(TEXT_BINDINGS).fill(request.query));
	}
	return { conditions, bindings };
}

/** Application form of one joined feed row. */
function rowOf(record: ChangeRecord): ActivityChangeRow {
	return {
		seq: record.seq,
		at: record.at,
		op: record.op,
		path: record.path,
		rev: record.rev,
		fromPath: record.from_path,
		fromRev: record.from_rev,
		origin: record.origin,
		size: record.size,
		kind: record.kind,
		clientName: record.client_name,
		clientKind: record.client_kind,
	};
}
