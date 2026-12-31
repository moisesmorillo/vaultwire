/**
 * Owner activity read: a newest-first page of vault changes with the client of each change, and
 * the text state of one change for a diff. It reads the feed and the retained revisions and
 * changes no row. The caller checks that the request comes from the configured owner. The results
 * hold note paths and note text, so no caller writes them to a log.
 * @packageDocumentation
 */
import {
	OWNER_ACTIVITY_LIMITS,
	OWNER_CONSOLE_CLIENT_ID,
	type OwnerActivityDetail,
	OwnerActivityDetailRequestSchema,
	OwnerActivityDetailSchema,
	type OwnerActivityDiff,
	type OwnerActivityEntry,
	type OwnerActivityPage,
	type OwnerActivityPageRequest,
	OwnerActivityPageRequestSchema,
	OwnerActivityPageSchema,
} from "@vaultwire/protocol";

/**
 * Origin of the feed row and the revision of a change that the owner made in the console, such as
 * a memory record deletion. No OAuth client has this ID, so each device applies that change. The
 * writers and the activity read use this one value.
 */
export const OWNER_CONSOLE_ORIGIN = OWNER_CONSOLE_CLIENT_ID;

/** One feed row with the facts of its revision and of its client, as storage holds them. */
export interface ActivityChangeRow {
	/** Vault-global feed sequence. */
	seq: number;
	/** Unix milliseconds of the change. */
	at: number;
	/** Stored operation: `put`, `delete` or `rename`. */
	op: string;
	/** Changed path. For a rename, the destination. */
	path: string;
	/** Revision of `path` that the change made. */
	rev: number;
	/** Rename source path, or `null` for the other operations. */
	fromPath: string | null;
	/**
	 * Revision of the tombstone that a rename left at `fromPath`. The last live source revision is
	 * one below it. `null` for the other operations.
	 */
	fromRev: number | null;
	/** Client ID that made the change, or {@link OWNER_CONSOLE_ORIGIN}. */
	origin: string;
	/** Byte size of the revision of the change, or `null` when the revision row is absent. */
	size: number | null;
	/** Kind of the revision of the change, or `null` when the revision row is absent. */
	kind: string | null;
	/** Registered client name, or `null` when the registry has no row for the origin. */
	clientName: string | null;
	/** Registered client kind, or `null` for an unknown kind and for an absent client row. */
	clientKind: string | null;
}

/** One bounded range of the feed, newest first. */
export interface ActivityRows {
	/** Matching rows of the examined range, at most the requested limit. */
	rows: ActivityChangeRow[];
	/** Exclusive cursor of the next older range, or `null` when no older row exists. */
	nextBefore: number | null;
	/** Exclusive cursor of the next newer range, or `null` when no newer row exists. */
	nextAfter: number | null;
	/** Whether retention removed feed rows below the oldest row. */
	pruned: boolean;
}

/** Facts of one retained revision that the diff decision needs. */
export interface ActivityRevision {
	/** Content hash. Empty for a tombstone. */
	hash: string;
	/** Stored kind: `text` or `blob`. */
	kind: string;
	/** Whether the revision is a tombstone. */
	deleted: boolean;
	/** UTF-8 byte count of the inline text, or `null` when the row has no inline text. */
	textBytes: number | null;
	/** Whole inline text when it fits the requested byte limit. `null` otherwise. */
	text: string | null;
}

/** Read-only storage that the owner activity read needs. No method changes a row. */
export interface OwnerActivityStore {
	/** Read one bounded feed range for a validated request. */
	page(request: OwnerActivityPageRequest): ActivityRows;
	/** Read the feed row at `seq`, or `null` when the feed has no such row. */
	change(seq: number): ActivityChangeRow | null;
	/**
	 * Read one revision, or `null` when no such row exists. The text comes back only when it has
	 * at most `maxTextBytes` UTF-8 bytes.
	 */
	revision(
		path: string,
		rev: number,
		maxTextBytes: number,
	): ActivityRevision | null;
}

/**
 * Read one page of the feed. Throws a `ZodError` on an invalid request, and when a stored row
 * does not fit the entry contract.
 */
export function readOwnerActivityPage(
	store: OwnerActivityStore,
	input: unknown,
): OwnerActivityPage {
	const request = OwnerActivityPageRequestSchema.parse(input);
	const range = store.page(request);
	return OwnerActivityPageSchema.parse({
		entries: range.rows.map(entryOf),
		next_before: range.nextBefore,
		next_after: range.nextAfter,
		floor_reached: range.nextBefore === null && range.pruned,
	});
}

/**
 * Read one change with the state of its texts, or `null` when the feed has no row at the
 * sequence. Throws a `ZodError` on an invalid request, and when a stored row does not fit the
 * entry contract.
 */
export function readOwnerActivityDetail(
	store: OwnerActivityStore,
	input: unknown,
): OwnerActivityDetail | null {
	const { seq } = OwnerActivityDetailRequestSchema.parse(input);
	const row = store.change(seq);
	if (row === null) return null;
	return OwnerActivityDetailSchema.parse({
		entry: entryOf(row),
		diff: diffOf(store, row),
	});
}

/**
 * Contract form of one feed row. A blank or absent client name falls back to the raw client ID.
 * The schema of the caller validates the operation and the kinds.
 */
function entryOf(row: ActivityChangeRow) {
	const ownerConsole = row.origin === OWNER_CONSOLE_ORIGIN;
	return {
		seq: row.seq,
		at: row.at,
		op: row.op,
		path: row.path,
		from_path: row.fromPath,
		rev: row.rev,
		size: row.size,
		kind: row.kind,
		origin: ownerConsole ? "owner_console" : "client",
		client: ownerConsole
			? null
			: {
					id: row.origin,
					name: row.clientName?.trim() || row.origin,
					kind: row.clientKind,
				},
	} satisfies Record<keyof OwnerActivityEntry, unknown>;
}

/** Why a retained revision gives no text for a diff. */
type NoText = "binary" | "too_large" | "missing";

/**
 * The whole text of a live revision, or the reason why it has none. `missing` is a text row
 * without inline text.
 */
function textOf(revision: ActivityRevision): { text: string } | NoText {
	if (revision.kind !== "text") return "binary";
	if (revision.textBytes === null) return "missing";
	if (revision.text === null) return "too_large";
	return { text: revision.text };
}

/**
 * Decide the text state of one change from its revision and its predecessor.
 *
 * The predecessor of a write or a delete is the revision below it on the same path. The
 * predecessor of a rename is the last live revision of the source path, one below the source
 * tombstone. A tombstone predecessor means that the path had no live content.
 */
function diffOf(
	store: OwnerActivityStore,
	row: ActivityChangeRow,
): OwnerActivityDiff {
	const limit = OWNER_ACTIVITY_LIMITS.textBytes;
	const revision = store.revision(row.path, row.rev, limit);
	if (revision === null) return { state: "revision_pruned" };
	if (row.op === "delete") {
		if (row.rev <= 1) return { state: "already_absent" };
		const removed = store.revision(row.path, row.rev - 1, limit);
		if (removed === null) return { state: "predecessor_pruned" };
		if (removed.deleted) return { state: "already_absent" };
		const before = textOf(removed);
		if (before === "missing") return { state: "predecessor_pruned" };
		if (typeof before === "string") return { state: before };
		return { state: "deleted", before: before.text };
	}
	// A write or a rename always makes a live revision. A tombstone here has no content to show.
	if (revision.deleted) return { state: "revision_pruned" };
	if (row.op === "rename") {
		const source =
			row.fromPath !== null && row.fromRev !== null && row.fromRev > 1
				? store.revision(row.fromPath, row.fromRev - 1, limit)
				: null;
		if (source === null || source.deleted)
			return { state: "predecessor_pruned" };
		if (source.hash === revision.hash) return { state: "renamed_only" };
		return changeOf(textOf(source), textOf(revision));
	}
	const after = textOf(revision);
	if (after === "missing") return { state: "revision_pruned" };
	if (typeof after === "string") return { state: after };
	if (row.rev <= 1) return { state: "created", after: after.text };
	const previous = store.revision(row.path, row.rev - 1, limit);
	if (previous === null) return { state: "predecessor_pruned" };
	if (previous.deleted) return { state: "created", after: after.text };
	return changeOf(textOf(previous), after);
}

/**
 * State of a change between two live revisions. The new revision decides first, then the
 * predecessor.
 */
function changeOf(
	before: { text: string } | NoText,
	after: { text: string } | NoText,
): OwnerActivityDiff {
	if (after === "missing") return { state: "revision_pruned" };
	if (typeof after === "string") return { state: after };
	if (before === "missing") return { state: "predecessor_pruned" };
	if (typeof before === "string") return { state: before };
	return { state: "text", before: before.text, after: after.text };
}
