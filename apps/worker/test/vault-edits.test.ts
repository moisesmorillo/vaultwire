import {
	type FileCommand,
	formatETag,
	IdempotencyKeySchema,
	noteEditIdentityBytes,
} from "@vaultwire/protocol";
import { prepareTextPayload } from "@worker/application/text-payload";
import {
	captureTextStoreState,
	TEXT_FIXTURE_CONTEXT,
	TEXT_FIXTURE_EPOCH,
	withTextStore,
} from "@worker/test-fixtures/text-files";
import { describe, expect, it } from "vitest";

/** Build a canonical exact-ETag replace command for revision 1 of one path. */
async function replaceCommand(
	path: string,
): Promise<Extract<FileCommand, { op: "edit" }>> {
	const edit = {
		kind: "replace" as const,
		replacements: [{ old_string: "a", new_string: "b" }],
	};
	const identity = noteEditIdentityBytes(edit);
	const payload = await prepareTextPayload(identity);
	return {
		op: "edit",
		intent: {
			op: "edit",
			epoch: TEXT_FIXTURE_EPOCH,
			paths: [path],
			precondition: { kind: "match", etag: formatETag(TEXT_FIXTURE_EPOCH, 1) },
			payload_hash: payload.payload_hash,
			size: identity.byteLength,
		},
		edit,
		key: IdempotencyKeySchema.parse("edit-blob-key-0001"),
	};
}

describe("native server-computed edits", () => {
	it("refuses a blob note with unsupported_append_kind and changes nothing", async () => {
		await withTextStore(async (fixture) => {
			const path = "notes/large-edit.md";
			fixture.storage.sql.exec(
				"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,blob_hash,deleted,updated_at,origin) VALUES (?, ?, 1, 1, ?, 1500000, 'blob', NULL, ?, 0, 321, 'seed-client')",
				path,
				path.toLowerCase(),
				"a".repeat(64),
				"a".repeat(64),
			);
			fixture.storage.sql.exec(
				"UPDATE meta SET value = '1' WHERE key = 'live_file_count'",
			);
			const command = await replaceCommand(path);
			const reservation = await fixture.coordinator.beginMutation(
				TEXT_FIXTURE_CONTEXT,
				{
					op: "edit",
					epoch: command.intent.epoch,
					paths: command.intent.paths,
					precondition: command.intent.precondition,
				},
				"rest",
				command.key,
			);
			if (!reservation.ok) throw new Error(reservation.failure.kind);
			const admission = await fixture.admissions.authorize(
				TEXT_FIXTURE_CONTEXT,
				command.intent,
				"rest",
				reservation.lease.admission_id,
			);
			if (!admission.ok) throw new Error(admission.failure.kind);
			const before = captureTextStoreState(fixture.storage);
			expect(
				await fixture.store.commitFileCommand(
					TEXT_FIXTURE_CONTEXT,
					command.intent,
					admission.ticket.id,
					command,
					"rest",
					command.key,
				),
			).toEqual({ ok: false, failure: { kind: "unsupported_append_kind" } });
			expect(captureTextStoreState(fixture.storage)).toEqual(before);
		});
	});
});
