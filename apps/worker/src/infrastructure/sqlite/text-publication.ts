/**
 * Shared publication of one ordinary head or one tombstone inside an open coordinator transaction.
 * History edits, appends, restores, deletes and memory capture use it.
 * @packageDocumentation
 */
import type { AuthorizationContext } from "@vaultwire/protocol";
import {
	classifyFilePath,
	EpochSchema,
	formatETag,
	pathKey,
} from "@vaultwire/protocol";
import { FileOperationDenied } from "@worker/application/files";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	addLogicalPayload,
	changeLogicalPayloadBytes,
	revisionLogicalPayloadBytes,
} from "@worker/infrastructure/sqlite/capacity";
import {
	changes,
	files,
	meta,
	revisions,
} from "@worker/infrastructure/sqlite/schema-model";
import { eq, sql } from "drizzle-orm";

/**
 * Publish one ordinary PUT head at `path`: a feed row, the file head, a retained revision, the
 * logical history counters, the Markdown search row and the live-file counter. It returns the
 * PUT receipt (201 for a new or deleted path, 200 for a live one).
 *
 * The caller owns the transaction, the preconditions and the payload identity. Only the client ID
 * of `context` is used, as the origin of the feed row and the revision. `hash` and `size`
 * describe the stored payload. A blob head passes `kind` `blob`, an empty `content` and its
 * `blobHash`. It throws `FileOperationDenied` (`invalid_request`) on an unsafe clock, revision or
 * sequence, and a plain `Error` when the feed sequence moved in the same transaction.
 */
export function publishTextAt(
	tx: VaultTransaction,
	context: Pick<AuthorizationContext, "client_id">,
	path: string,
	content: string,
	hash: string,
	size: number,
	now: number,
	kind = "text",
	blobHash: string | null = null,
) {
	if (!Number.isSafeInteger(now))
		throw new FileOperationDenied({ kind: "invalid_request" });
	const prior = tx.select().from(files).where(eq(files.path, path)).all()[0];
	const rev = (prior?.rev ?? 0) + 1;
	const seq = readCounter(tx, "head_seq") + 1;
	if (![rev, seq].every(Number.isSafeInteger))
		throw new FileOperationDenied({ kind: "invalid_request" });
	const change = tx
		.insert(changes)
		.values({ op: "put", path, rev, hash, origin: context.client_id, at: now })
		.returning({ seq: changes.seq })
		.all()[0];
	if (!change || change.seq !== seq)
		throw new Error("Mutation sequence changed");
	addLogicalPayload(
		tx,
		"changes",
		changeLogicalPayloadBytes({
			seq: change.seq,
			op: "put",
			path,
			rev,
			hash,
			origin: context.client_id,
			at: now,
		}),
	);
	const values = {
		path,
		pathKey: pathKey(path),
		rev,
		seq,
		hash,
		size,
		kind,
		content: kind === "text" ? content : null,
		blobHash,
		renamedTo: null,
		deleted: 0,
		updatedAt: now,
		origin: context.client_id,
	};
	if (prior) tx.update(files).set(values).where(eq(files.path, path)).run();
	else tx.insert(files).values(values).run();
	tx.insert(revisions)
		.values({
			path,
			rev,
			hash,
			size,
			kind,
			content: kind === "text" ? content : null,
			blobHash,
			deleted: 0,
			origin: context.client_id,
			at: now,
		})
		.run();
	addLogicalPayload(
		tx,
		"revisions",
		revisionLogicalPayloadBytes({
			path,
			rev,
			hash,
			size,
			kind,
			content: kind === "text" ? content : null,
			blobHash,
			deleted: 0,
			origin: context.client_id,
			at: now,
		}),
	);
	tx.run(sql`DELETE FROM files_fts WHERE path = ${path}`);
	if (kind === "text" && classifyFilePath(path) === "markdown")
		tx.run(
			sql`INSERT INTO files_fts(path, content) VALUES (${path}, ${content})`,
		);
	tx.update(meta)
		.set({ value: String(seq) })
		.where(eq(meta.key, "head_seq"))
		.run();
	if (!prior || prior.deleted === 1) {
		const liveCount = readCounter(tx, "live_file_count");
		if (!Number.isSafeInteger(liveCount + 1))
			throw new FileOperationDenied({ kind: "invalid_request" });
		tx.update(meta)
			.set({ value: String(liveCount + 1) })
			.where(eq(meta.key, "live_file_count"))
			.run();
	}
	const epoch = EpochSchema.parse(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "epoch"))
			.all()[0]?.value,
	);
	return {
		status: prior?.deleted === 0 ? (200 as const) : (201 as const),
		body: {
			path,
			etag: formatETag(epoch, rev),
			seq,
			hash,
			size,
			deleted: false,
		},
	};
}

/**
 * Publish one tombstone at `path`: a `delete` feed row, the deleted file head, a revision without
 * content, the logical history counters, the search row removal and the live-file counter. The
 * older revisions keep their text until retention removes them. It returns the delete receipt (200
 * for a live path, 201 for one that had no live file).
 *
 * The caller owns the transaction and the preconditions. Only the client ID of `context` is used,
 * as the origin of the feed row and the revision. It throws a plain `Error` on an unsafe revision,
 * sequence or counter.
 */
export function publishTombstoneAt(
	tx: VaultTransaction,
	context: Pick<AuthorizationContext, "client_id">,
	path: string,
	now: number,
) {
	const prior = tx.select().from(files).where(eq(files.path, path)).all()[0];
	const rev = (prior?.rev ?? 0) + 1;
	const head = readCounter(tx, "head_seq");
	const live = readCounter(tx, "live_file_count");
	const nextLive = live - (prior?.deleted === 0 ? 1 : 0);
	if (!Number.isSafeInteger(rev) || rev <= 0 || !Number.isSafeInteger(head + 1))
		throw new Error("Unsafe text revision or sequence");
	if (nextLive < 0) throw new Error("Unsafe live file counter");
	const origin = context.client_id;
	const feed = { op: "delete", path, rev, hash: "", origin, at: now };
	const change = tx
		.insert(changes)
		.values(feed)
		.returning({ seq: changes.seq })
		.all()[0];
	if (!change || !Number.isSafeInteger(change.seq) || change.seq <= head)
		throw new Error("Unsafe text change sequence");
	const { seq } = change;
	addLogicalPayload(tx, "changes", changeLogicalPayloadBytes({ ...feed, seq }));
	const revision = {
		path,
		rev,
		hash: "",
		size: 0,
		kind: prior?.kind ?? "text",
		content: null,
		blobHash: prior?.blobHash ?? null,
		deleted: 1,
		origin,
	};
	const tombstone = {
		...revision,
		pathKey: pathKey(path),
		seq,
		renamedTo: null,
		updatedAt: now,
	};
	if (prior) tx.update(files).set(tombstone).where(eq(files.path, path)).run();
	else tx.insert(files).values(tombstone).run();
	tx.insert(revisions)
		.values({ ...revision, at: now })
		.run();
	addLogicalPayload(
		tx,
		"revisions",
		revisionLogicalPayloadBytes({ ...revision, at: now }),
	);
	tx.run(sql`DELETE FROM files_fts WHERE path = ${path}`);
	for (const [key, value] of [
		["head_seq", seq],
		["live_file_count", nextLive],
	] as const)
		tx.update(meta)
			.set({ value: String(value) })
			.where(eq(meta.key, key))
			.run();
	const epoch = EpochSchema.parse(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "epoch"))
			.all()[0]?.value,
	);
	return {
		status: prior?.deleted === 0 ? (200 as const) : (201 as const),
		body: {
			path,
			etag: formatETag(epoch, rev),
			seq,
			hash: "",
			size: 0,
			deleted: true,
		},
	};
}

/** Read one canonical nonnegative `meta` counter in the open transaction. Throws on a malformed value. */
export function readCounter(tx: VaultTransaction, key: string): number {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, key))
		.all()[0]?.value;
	if (
		value === undefined ||
		!/^(0|[1-9][0-9]*)$/.test(value) ||
		!Number.isSafeInteger(Number(value))
	)
		throw new Error("Invalid vault counter");
	return Number(value);
}
