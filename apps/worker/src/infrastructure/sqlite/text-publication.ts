/**
 * Shared ordinary PUT publication of one text or blob head inside an open coordinator
 * transaction. History edits, appends, restores and memory capture use it.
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
