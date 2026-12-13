import { env, runInDurableObject } from "cloudflare:test";
import {
	type AuthorizationContext,
	EMPTY_PAYLOAD_HASH,
	formatETag,
	IdempotencyKeySchema,
	type NoteQueryRequest,
	NoteQueryRequestSchema,
	type NoteQueryResponse,
	RenameReservationSchema,
	TextMutationIntentSchema,
} from "@vaultwire/protocol";
import {
	encodeQueryCursor,
	queryFingerprint,
} from "@worker/application/note-query";
import { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import { SqliteNoteQueryStore } from "@worker/infrastructure/sqlite/note-query";
import { describe, expect, it } from "vitest";

/** Writer and reader identity for the synthetic query vault. */
const context: AuthorizationContext = {
	client_id: "query-client",
	grant_id: "query-grant",
	scopes: ["vault:read", "vault:write", "vault:delete"],
};

/** Native Vault stub type used by the helpers. */
type VaultStub = ReturnType<typeof env.VAULTS.get>;

/** Unique idempotency key counter of this file. */
let keyCounter = 0;

/** Return a fresh idempotency key for one mutation. */
function nextKey() {
	keyCounter += 1;
	return IdempotencyKeySchema.parse(`query-key-${keyCounter}-0000`);
}

/** Read the current vault epoch through the native authority. */
async function epochOf(stub: VaultStub): Promise<string> {
	const current = await stub.getCurrentEpoch(context, "put");
	if (!current.ok) throw new Error(current.failure.kind);
	return current.current_epoch;
}

/** Hash exact UTF-8 text for real native mutation descriptors. */
async function hashText(value: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** Reserve, authorize, and commit one text mutation. Return the new revision. */
async function mutate(
	stub: VaultStub,
	op: "put" | "delete",
	path: string,
	content: string | undefined,
	revision?: number,
): Promise<number> {
	const epoch = await epochOf(stub);
	const intent = TextMutationIntentSchema.parse({
		op,
		epoch,
		paths: [path],
		precondition:
			revision === undefined
				? { kind: "absent" }
				: { kind: "match", etag: formatETag(epoch, revision) },
		payload_hash:
			content === undefined ? EMPTY_PAYLOAD_HASH : await hashText(content),
		size:
			content === undefined ? 0 : new TextEncoder().encode(content).byteLength,
	});
	const key = nextKey();
	const reservation = await stub.beginMutation(
		context,
		{
			op: intent.op,
			epoch: intent.epoch,
			paths: intent.paths,
			precondition: intent.precondition,
		},
		"rest",
		key,
	);
	if (!reservation.ok) throw new Error(reservation.failure.kind);
	const authorized = await stub.authorize(
		context,
		intent,
		"rest",
		reservation.lease.admission_id,
	);
	if (!authorized.ok) throw new Error(authorized.failure.kind);
	const result = await stub.commitText(
		context,
		intent,
		authorized.ticket.id,
		content,
		"rest",
		key,
	);
	if (!result.ok) throw new Error(result.failure.kind);
	return Number(result.response.body.etag.slice(34, -1));
}

/** Rename one live note through the real source reservation and history command. */
async function rename(
	stub: VaultStub,
	source: string,
	destination: string,
	revision: number,
): Promise<void> {
	const epoch = await epochOf(stub);
	const reservation = RenameReservationSchema.parse({
		path: source,
		if_match: formatETag(epoch, revision),
	});
	const lease = await stub.beginRenameSource(context, reservation, "rest");
	if (!lease.ok) throw new Error(lease.failure.kind);
	const body = { to: destination };
	const payload = JSON.stringify(body);
	const intent = {
		op: "rename" as const,
		epoch,
		paths: [source, destination],
		precondition: { kind: "match" as const, etag: reservation.if_match },
		payload_hash: await hashText(payload),
		size: new TextEncoder().encode(payload).byteLength,
	};
	const authorized = await stub.authorizeRenameSource(
		context,
		intent,
		lease.lease.admission_id,
		"rest",
	);
	if (!authorized.ok) throw new Error(authorized.failure.kind);
	const result = await stub.commitFileCommand(
		context,
		intent,
		authorized.ticket.id,
		{ op: "rename", intent, body },
		"rest",
	);
	if (!result.ok) throw new Error(result.failure.kind);
}

/**
 * Query under a fresh body-free read ticket. With `scanBytes`, run a store with a lower scan
 * budget inside the Durable Object instead of the Vault RPC.
 */
async function query(
	stub: VaultStub,
	input: Partial<NoteQueryRequest>,
	scanBytes?: number,
): Promise<NoteQueryResponse> {
	const authorized = await stub.authorize(
		context,
		{
			op: "read",
			paths: [],
			precondition: { kind: "none" },
			payload_hash: EMPTY_PAYLOAD_HASH,
			size: 0,
		},
		"rest",
	);
	if (!authorized.ok) throw new Error(authorized.failure.kind);
	const request = NoteQueryRequestSchema.parse(input);
	try {
		if (scanBytes === undefined)
			return await stub.queryNotes(context, request, authorized.ticket.id);
		return await runInDurableObject(stub, (_instance, state) =>
			new SqliteNoteQueryStore(
				state.storage,
				new SqliteAdmissionAuthority(state.storage, {
					now: Date.now,
					newTicketId: () => "0".repeat(32),
				}),
				{ scanBytes },
			).query(context, request, authorized.ticket.id),
		);
	} finally {
		await stub.finishAdmission(context, authorized.ticket.id, "settled");
	}
}

/** Unwrap a successful query page or fail with the returned failure kind. */
function page(response: NoteQueryResponse) {
	if (!response.ok) throw new Error(response.failure.kind);
	return response.body;
}

describe("native structured query", () => {
	it("selects typed frontmatter inside the prefix with coverage and errors", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		const notes: [string, string][] = [
			["Q/open.md", "---\nstatus: open\nprocessed: false\n---\nbody"],
			["Q/done.md", "---\nstatus: done\nprocessed: true\n---\nbody"],
			["Q/plain.md", "no frontmatter"],
			["Q/bad.md", "---\nstatus: [open\n---\nbody"],
			// The first candidate closing line is a long key, so the scan reads a longer window.
			["Q/dash.md", `---\nstatus: open\n----${"k".repeat(60)}: 1\n---\nbody`],
			["Q/canvas.canvas", "{}"],
			["Other/open.md", "---\nstatus: open\n---\n"],
		];
		for (const [path, content] of notes)
			await mutate(stub, "put", path, content);
		const epoch = await epochOf(stub);
		const result = page(
			await query(stub, {
				prefix: "Q/",
				where: [{ property: "processed", op: "ne", value: true }],
				properties: ["status"],
			}),
		);
		expect(result.epoch).toBe(epoch);
		expect(result.rows.map((row) => [row.path, row.properties])).toEqual([
			["Q/dash.md", { status: "open" }],
			["Q/open.md", { status: "open" }],
			["Q/plain.md", {}],
		]);
		expect(result.coverage).toEqual({
			scanned: 5,
			parsed: 4,
			matched: 3,
			large_skipped: 0,
			errors: 1,
			scan_limited: false,
		});
		expect(result.errors).toEqual([
			{
				path: "Q/bad.md",
				etag: formatETag(epoch, 1),
				code: "frontmatter_invalid",
			},
		]);
		expect(result).not.toHaveProperty("next_cursor");
	});

	it("projects keys named constructor and prototype at the top level and nested", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await mutate(
			stub,
			"put",
			"Q/keys.md",
			"---\nconstructor: x\nprototype:\n  constructor:\n    prototype: 1\nnested:\n  constructor: [1, {prototype: null}]\n---\nbody",
		);
		const result = page(
			await query(stub, {
				where: [{ property: "constructor", op: "eq", value: "x" }],
				properties: ["constructor", "prototype", "nested"],
			}),
		);
		expect(result.rows).toHaveLength(1);
		expect(JSON.stringify(result.rows[0]?.properties)).toBe(
			'{"constructor":"x","prototype":{"constructor":{"prototype":1}},"nested":{"constructor":[1,{"prototype":null}]}}',
		);
	});

	it("decides an unclosed block by SQLite characters, also with astral characters", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		// 40,004 code points and 80,004 UTF-16 units: the whole note is inside the window.
		await mutate(
			stub,
			"put",
			"Q/astral.md",
			`---\n${"\u{1F600}".repeat(40_000)}`,
		);
		const result = page(await query(stub, {}));
		expect(result.rows.map((row) => row.path)).toEqual(["Q/astral.md"]);
		expect(result.coverage).toMatchObject({ scanned: 1, parsed: 1, errors: 0 });
	});

	it("refuses a query without its active read ticket", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await mutate(stub, "put", "Q/a.md", "---\na: 1\n---\n");
		await expect(
			stub.queryNotes(
				context,
				NoteQueryRequestSchema.parse({}),
				"f".repeat(32),
			),
		).resolves.toMatchObject({ ok: false });
	});

	it("refuses a context without vault:read and never shows another vault", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		const other = env.VAULTS.get(env.VAULTS.newUniqueId());
		await mutate(other, "put", "Q/foreign.md", "---\na: 1\n---\n");
		await mutate(stub, "put", "Q/own.md", "---\na: 1\n---\n");
		expect(page(await query(stub, {})).rows.map((row) => row.path)).toEqual([
			"Q/own.md",
		]);
		const authorized = await stub.authorize(
			context,
			{
				op: "read",
				paths: [],
				precondition: { kind: "none" },
				payload_hash: EMPTY_PAYLOAD_HASH,
				size: 0,
			},
			"rest",
		);
		if (!authorized.ok) throw new Error(authorized.failure.kind);
		expect(
			await stub.queryNotes(
				{ ...context, scopes: ["vault:write"] },
				NoteQueryRequestSchema.parse({}),
				authorized.ticket.id,
			),
		).toEqual({ ok: false, failure: { kind: "forbidden_scope" } });
		await stub.finishAdmission(context, authorized.ticket.id, "settled");
	});

	it("refuses a cursor from another query or another epoch", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		for (const name of ["a", "b", "c"])
			await mutate(stub, "put", `Q/${name}.md`, "---\nk: 1\n---\n");
		const first = page(await query(stub, { prefix: "Q/", limit: 1 }));
		expect(first.next_cursor).toBeDefined();
		expect(
			await query(stub, {
				prefix: "Q/",
				where: [{ property: "k", op: "eq", value: 1 }],
				cursor: first.next_cursor,
			}),
		).toEqual({ ok: false, failure: { kind: "invalid_request" } });
		expect(await query(stub, { prefix: "Q/", cursor: "not-a-cursor" })).toEqual(
			{
				ok: false,
				failure: { kind: "invalid_request" },
			},
		);
		const epoch = await epochOf(stub);
		const foreign = encodeQueryCursor({
			v: 1,
			epoch: "b".repeat(32),
			fingerprint: await queryFingerprint(
				NoteQueryRequestSchema.parse({ prefix: "Q/" }),
			),
			head_seq: 0,
			after: { keys: [], path: "Q/a.md" },
		});
		expect(await query(stub, { prefix: "Q/", cursor: foreign })).toEqual({
			ok: false,
			failure: { kind: "epoch_mismatch", current_epoch: epoch },
		});
	});

	it("pages by keyset and reports update, rename, and delete between pages", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		const revisions = new Map<string, number>();
		for (const index of [0, 1, 2, 3, 4, 5]) {
			const path = `Q/a${index}.md`;
			revisions.set(
				path,
				await mutate(
					stub,
					"put",
					path,
					`---\nstatus: open\nn: ${index}\n---\n`,
				),
			);
		}
		const request = {
			prefix: "Q/",
			where: [{ property: "status", op: "eq" as const, value: "open" }],
			properties: ["n"],
			limit: 2,
		};
		const stable = [page(await query(stub, request))];
		while (stable.at(-1)?.next_cursor !== undefined)
			stable.push(
				page(
					await query(stub, { ...request, cursor: stable.at(-1)?.next_cursor }),
				),
			);
		expect(stable.map((item) => item.rows.map((row) => row.path))).toEqual([
			["Q/a0.md", "Q/a1.md"],
			["Q/a2.md", "Q/a3.md"],
			["Q/a4.md", "Q/a5.md"],
		]);
		expect(stable.map((item) => item.changed)).toEqual([false, false, false]);

		const first = page(await query(stub, request));
		const updated = await mutate(
			stub,
			"put",
			"Q/a3.md",
			"---\nstatus: open\nn: 33\n---\n",
			revisions.get("Q/a3.md"),
		);
		await mutate(
			stub,
			"delete",
			"Q/a2.md",
			undefined,
			revisions.get("Q/a2.md"),
		);
		await rename(stub, "Q/a4.md", "Q/a9.md", revisions.get("Q/a4.md") ?? 0);
		await mutate(
			stub,
			"put",
			"Q/a5.md",
			"---\nstatus: closed\n---\n",
			revisions.get("Q/a5.md"),
		);
		const second = page(
			await query(stub, { ...request, cursor: first.next_cursor }),
		);
		const epoch = await epochOf(stub);
		expect(second.changed).toBe(true);
		expect(second.rows).toEqual([
			expect.objectContaining({
				path: "Q/a3.md",
				etag: formatETag(epoch, updated),
				properties: { n: 33 },
			}),
			expect.objectContaining({ path: "Q/a9.md", properties: { n: 4 } }),
		]);
		expect(second).not.toHaveProperty("next_cursor");
		expect(second.coverage.matched).toBe(4);
	});

	it("reads only frontmatter bytes of notes with large bodies", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		const body = `\n${"Body line with --- and ... markers.\n".repeat(8_000)}`;
		for (let index = 0; index < 12; index += 1)
			await mutate(
				stub,
				"put",
				`Big/n${String(index).padStart(2, "0")}.md`,
				`---\nstatus: open\nn: ${index}\n---${body}`,
			);
		await mutate(stub, "put", "Big/plain.md", `# Plain${body}`);
		// Each frontmatter head is below 100 bytes, and each body is near 290,000 bytes.
		const narrow = page(
			await query(
				stub,
				{ where: [{ property: "status", op: "eq", value: "open" }], limit: 20 },
				12 * 100,
			),
		);
		expect(narrow.coverage).toMatchObject({
			scanned: 13,
			matched: 12,
			scan_limited: false,
		});
		const limited = page(
			await query(
				stub,
				{ where: [{ property: "status", op: "eq", value: "open" }] },
				150,
			),
		);
		expect(limited.coverage.scan_limited).toBe(true);
		expect(limited.coverage.scanned).toBeLessThan(13);
	});
});
