import {
	MEMORY_IMPORT_SELECTION_MAX,
	type MemoryImportSelection,
	MemoryImportSelectionSchema,
	MemoryRecordKindSchema,
} from "@vaultwire/protocol";
import { captureFingerprintState } from "@worker/application/memory-capture";
import {
	MEMORY_GENERAL_SCOPE,
	memoryFingerprint,
} from "@worker/application/memory-notes";
import type {
	ImportCounts,
	ImportEntry,
	ImportOutcome,
} from "@worker/application/memory-owner";
import { sha256Sync } from "@worker/application/sha256";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	CaptureRefusal,
	type SqliteMemoryCapture,
} from "@worker/infrastructure/sqlite/memory-capture";
import {
	memoryImportItems as items,
	memoryLedger,
	memoryProjects,
	meta,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, count, eq, gt, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** A row stays immutable from staging until expiry or owner confirmation. */
type Staged = typeof items.$inferSelect;
/** Omit the stored fingerprint and grant from the page. */
function entry(row: Staged): ImportEntry {
	return {
		id: row.itemId,
		kind: row.kind,
		condition: row.condition,
		learning: row.learning,
		origin: row.origin,
		client: row.clientId,
		hint: row.scopeHint,
		expiresAt: row.expiresAt,
	};
}
/** A selected row with the owner's destination, never the staging hint. */
type Selected = {
	row: Staged;
	destination: MemoryImportSelection["items"][number]["destination"];
};
/** Hash UTF-8 JSON tuples in ID order. The order of browser fields does not affect approval. */
function digest(epoch: string, project: string, selected: Selected[]): string {
	const tuples = selected
		.map(
			({ row, destination }) =>
				[row.itemId, destination, row.fingerprint] as const,
		)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const bytes = new TextEncoder().encode(
		JSON.stringify([epoch, project, ...tuples]),
	);
	return Array.from(sha256Sync(bytes), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}
/** Determine the effect from the destination ledger. A retired fact cannot return through import. */
function plan(
	tx: VaultTransaction,
	{ row, destination }: Selected,
): { effect: keyof ImportCounts; scope: string; fingerprint: string } {
	const scope =
		destination === "general" ? MEMORY_GENERAL_SCOPE : row.projectId;
	const fingerprint = memoryFingerprint(
		scope,
		row.kind,
		row.condition,
		row.learning,
	);
	if (destination === "discard")
		return { scope, fingerprint, effect: "discarded" };
	const matches = tx
		.select({ state: memoryLedger.state })
		.from(memoryLedger)
		.where(
			and(
				eq(memoryLedger.scope, scope),
				eq(memoryLedger.fingerprint, fingerprint),
			),
		)
		.all();
	const state = captureFingerprintState(matches.map((match) => match.state));
	const effect =
		state === "current"
			? "duplicate"
			: state !== "none"
				? "retired"
				: destination === "general"
					? "published_general"
					: "published_project";
	return { scope, fingerprint, effect };
}
/** Owner-only staging reads and atomic publication. The Vault checks the subject before each call. */
export class SqliteMemoryImportOwner {
	private readonly db;
	/** Share the Vault capture writer and its projection. The clock returns Unix milliseconds. */
	constructor(
		storage: DurableObjectStorage,
		private readonly capture: SqliteMemoryCapture,
		private readonly now: () => number,
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}
	/** Count only live rows inside the admin page transaction. */
	counts(): Record<string, number> {
		const rows = this.db
			.select({ project: items.projectId, n: count() })
			.from(items)
			.where(gt(items.expiresAt, this.now()))
			.groupBy(items.projectId)
			.all();
		return Object.fromEntries(rows.map((row) => [row.project, row.n]));
	}
	/** A project ID reads the list. Only a checked confirmation can consume staged rows. */
	run(input: string | MemoryImportSelection, publish: boolean): ImportOutcome {
		const parsed =
			typeof input === "string"
				? null
				: MemoryImportSelectionSchema.safeParse(input);
		if (parsed && !parsed.success) return { code: "invalid" };
		const selection = parsed?.data;
		const project = typeof input === "string" ? input : input.project;
		if (publish && !selection?.binding) return { code: "invalid" };
		try {
			return this.db.transaction((tx): ImportOutcome => {
				const known = tx
					.select()
					.from(memoryProjects)
					.where(eq(memoryProjects.projectId, project))
					.get();
				if (!known) return { code: "not_found" };
				if (known.state === "suspended") return { code: "suspended" };
				const epoch = tx
					.select()
					.from(meta)
					.where(eq(meta.key, "epoch"))
					.get()?.value;
				if (!epoch) throw new Error("Missing vault epoch");
				const now = this.now();
				const live = and(
					eq(items.projectId, project),
					gt(items.expiresAt, now),
				);
				const view = { project, label: known.displayPath, epoch, more: 0 };
				if (!selection) {
					const rows = tx
						.select()
						.from(items)
						.where(live)
						.orderBy(items.createdAt, items.itemId)
						.limit(MEMORY_IMPORT_SELECTION_MAX)
						.all();
					const total =
						tx.select({ n: count() }).from(items).where(live).get()?.n ?? 0;
					return {
						view: {
							...view,
							items: rows.map(entry),
							more: total - rows.length,
						},
					};
				}
				if (epoch !== selection.epoch) return { code: "changed" };
				const rows = tx
					.select()
					.from(items)
					.where(
						and(
							live,
							inArray(
								items.itemId,
								selection.items.map((item) => item.id),
							),
						),
					)
					.all();
				const selected: Selected[] = [];
				for (const { id, destination } of selection.items) {
					const row = rows.find((item) => item.itemId === id);
					if (
						!row ||
						row.fingerprint !==
							memoryFingerprint(project, row.kind, row.condition, row.learning)
					)
						return { code: "changed" };
					selected.push({ row, destination });
				}
				const binding = digest(epoch, project, selected);
				if (!publish)
					return {
						view: {
							...view,
							binding,
							items: selected.map((item) => ({
								...entry(item.row),
								choice: {
									destination: item.destination,
									effect: plan(tx, item).effect,
								},
							})),
						},
					};
				if (binding !== selection.binding) return { code: "changed" };
				if (
					!selection.confirm_general &&
					selected.some((item) => item.destination === "general")
				)
					return { code: "invalid" };
				const counts: ImportCounts = {
					published_project: 0,
					published_general: 0,
					duplicate: 0,
					retired: 0,
					discarded: 0,
				};
				for (const item of selected) {
					const { row } = item;
					const { effect, scope, fingerprint } = plan(tx, item);
					if (
						effect === "published_general" ||
						effect === "published_project"
					) {
						this.capture.createImported(tx, scope, epoch, now, fingerprint, {
							kind: MemoryRecordKindSchema.parse(row.kind),
							condition: row.condition,
							learning: row.learning,
							source: `import:${row.origin}`,
							evidence: `- Import from ${row.origin}, approved by the owner.`,
						});
					}
					tx.delete(items)
						.where(
							and(eq(items.projectId, project), eq(items.itemId, row.itemId)),
						)
						.run();
					counts[effect]++;
				}
				return { counts };
			});
		} catch (error) {
			if (
				error instanceof CaptureRefusal &&
				(error.capacity || error.oversized)
			)
				return {
					code: "capacity",
					limit: error.capacity?.limit ?? "note_bytes",
				};
			// Keep storage diagnostics out of the RPC exception log after rollback.
			return { code: "unavailable" };
		}
	}
}
