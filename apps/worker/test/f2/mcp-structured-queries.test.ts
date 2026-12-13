import { env } from "cloudflare:test";
import {
	McpQueryNotesResultSchema,
	McpReadNotesResultSchema,
} from "@vaultwire/protocol";
import {
	activeAdmissionStates,
	issueToken,
	postMcp,
} from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	localCallTool,
	mutationReceipt,
	toolFailure,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { describe, expect, it, vi } from "vitest";

/** Call `query_notes` and parse its canonical result. */
async function queryNotes(token: string, args: object) {
	const result = await toolResult(await callTool(token, "query_notes", args));
	expect(result.isError, JSON.stringify(result.structuredContent)).not.toBe(
		true,
	);
	return McpQueryNotesResultSchema.parse(result.structuredContent);
}

/** Call `read_notes` and parse its canonical result. */
async function readNotes(token: string, args: object) {
	const result = await toolResult(await callTool(token, "read_notes", args));
	expect(result.isError, JSON.stringify(result.structuredContent)).not.toBe(
		true,
	);
	return McpReadNotesResultSchema.parse(result.structuredContent);
}

/** Create synthetic notes through `create_note` and return their ETags by path. */
async function createNotes(
	token: string,
	notes: readonly (readonly [string, string])[],
) {
	const epoch = await currentEpoch(token);
	const etags = new Map<string, string>();
	for (const [path, content] of notes)
		etags.set(
			path,
			(
				await mutationReceipt(
					await callTool(token, "create_note", { path, epoch, content }),
				)
			).etag,
		);
	return etags;
}

describe("query_notes", () => {
	it("selects typed frontmatter with canonical row URLs and projected url properties", async () => {
		const { token } = await issueToken();
		const folder = `Query/${crypto.randomUUID()}/`;
		const etags = await createNotes(token, [
			[
				`${folder}a.md`,
				"---\nstatus: open\nurl: https://example.test/a\npriority: 2\n---\nbody",
			],
			[`${folder}b.md`, "---\nstatus: done\npriority: 1\n---\nbody"],
			[`${folder}c.md`, "plain body"],
			[`${folder}d.md`, "---\nstatus: [open\n---\nbody"],
			[`${folder}e.md`, "---\nstatus: open\npriority: 1\n---\nbody"],
		]);
		const epoch = await currentEpoch(token);
		const open = await queryNotes(token, {
			prefix: folder,
			where: [{ property: "status", op: "eq", value: "open" }],
			properties: ["url", "status"],
			sort: [{ property: "priority" }],
		});
		expect(open.epoch).toBe(epoch);
		expect(open.rows).toEqual([
			{
				path: `${folder}e.md`,
				etag: etags.get(`${folder}e.md`),
				size: expect.any(Number),
				updated_at: expect.any(Number),
				properties: { status: "open" },
				url: `https://service.test/open#file=${encodeURIComponent(`${folder}e.md`)}`,
			},
			{
				path: `${folder}a.md`,
				etag: etags.get(`${folder}a.md`),
				size: expect.any(Number),
				updated_at: expect.any(Number),
				properties: { url: "https://example.test/a", status: "open" },
				url: `https://service.test/open#file=${encodeURIComponent(`${folder}a.md`)}`,
			},
		]);
		expect(open.coverage).toEqual({
			scanned: 5,
			parsed: 4,
			matched: 2,
			large_skipped: 0,
			errors: 1,
			scan_limited: false,
		});
		expect(open.errors).toEqual([
			{
				path: `${folder}d.md`,
				etag: etags.get(`${folder}d.md`),
				code: "frontmatter_invalid",
			},
		]);
		expect(open.changed).toBe(false);
		const plain = await queryNotes(token, {
			prefix: folder,
			where: [{ property: "status", op: "ne", value: "done" }],
			include_url: false,
		});
		expect(plain.rows.map((row) => row.path)).toEqual([
			`${folder}a.md`,
			`${folder}c.md`,
			`${folder}e.md`,
		]);
		expect(plain.rows[0]).not.toHaveProperty("url");
		expect(plain.rows[0]).not.toHaveProperty("properties");
	});

	it("projects keys named constructor and prototype through MCP output validation", async () => {
		const { token } = await issueToken();
		const folder = `Query/${crypto.randomUUID()}/`;
		await createNotes(token, [
			[
				`${folder}keys.md`,
				"---\nconstructor: x\nprototype:\n  constructor:\n    prototype: 1\nnested:\n  constructor: [1, {prototype: null}]\n---\nbody",
			],
		]);
		const response = await callTool(token, "query_notes", {
			prefix: folder,
			properties: ["constructor", "prototype", "nested"],
			include_url: false,
		});
		const text = await response.text();
		expect(text).toContain(
			'"properties":{"constructor":"x","prototype":{"constructor":{"prototype":1}},"nested":{"constructor":[1,{"prototype":null}]}}',
		);
		const message = JSON.parse(text) as {
			result: { isError?: boolean; structuredContent: unknown };
		};
		expect(message.result.isError).not.toBe(true);
		expect(
			McpQueryNotesResultSchema.parse(message.result.structuredContent).rows,
		).toHaveLength(1);
	});

	it("pages with a cursor, reports changes, and refuses a cursor of another query", async () => {
		const { token } = await issueToken();
		const folder = `Query/${crypto.randomUUID()}/`;
		await createNotes(
			token,
			[0, 1, 2, 3, 4].map(
				(index) =>
					[`${folder}n${index}.md`, `---\nn: ${index}\n---\n`] as const,
			),
		);
		const first = await queryNotes(token, {
			prefix: folder,
			limit: 2,
			include_url: false,
		});
		expect(first.rows.map((row) => row.path)).toEqual([
			`${folder}n0.md`,
			`${folder}n1.md`,
		]);
		expect(first.next_cursor).toBeDefined();
		const second = await queryNotes(token, {
			prefix: folder,
			limit: 2,
			include_url: false,
			cursor: first.next_cursor,
		});
		expect(second.rows.map((row) => row.path)).toEqual([
			`${folder}n2.md`,
			`${folder}n3.md`,
		]);
		expect(second.changed).toBe(false);
		await createNotes(token, [[`${folder}n5.md`, "---\nn: 5\n---\n"]]);
		const third = await queryNotes(token, {
			prefix: folder,
			limit: 2,
			include_url: false,
			cursor: second.next_cursor,
		});
		expect(third.rows.map((row) => row.path)).toEqual([
			`${folder}n4.md`,
			`${folder}n5.md`,
		]);
		expect(third.changed).toBe(true);
		const epoch = await currentEpoch(token);
		await toolFailure(
			await callTool(token, "query_notes", {
				prefix: `${folder}n`,
				cursor: first.next_cursor,
			}),
			epoch,
			"invalid_request",
		);
	});
});

describe("read_notes", () => {
	it("reads in input order with duplicates, stale ETags, typed failures, and no held admissions", async () => {
		const { token, clientId } = await issueToken();
		const folder = `Batch/${crypto.randomUUID()}/`;
		const etags = await createNotes(token, [
			[`${folder}a.md`, "alpha"],
			[`${folder}b.md`, "bravo"],
		]);
		const epoch = await currentEpoch(token);
		const stale = `"${epoch}.99"`;
		const result = await readNotes(token, {
			items: [
				{ path: `${folder}a.md` },
				{ path: `${folder}b.md`, offset: 1, length: 2 },
				{ path: `${folder}a.md` },
				{ path: `${folder}missing.md` },
				{ path: `${folder}b.md`, etag: stale },
			],
		});
		expect(result).toEqual({
			epoch,
			items: [
				{
					index: 0,
					path: `${folder}a.md`,
					ok: true,
					etag: etags.get(`${folder}a.md`),
					content: "alpha",
					truncated: false,
					url: `https://service.test/open#file=${encodeURIComponent(`${folder}a.md`)}`,
				},
				{
					index: 1,
					path: `${folder}b.md`,
					ok: true,
					etag: etags.get(`${folder}b.md`),
					content: "ra",
					truncated: true,
					url: `https://service.test/open#file=${encodeURIComponent(`${folder}b.md`)}`,
				},
				{ index: 2, path: `${folder}a.md`, duplicate_of: 0 },
				{
					index: 3,
					path: `${folder}missing.md`,
					ok: false,
					code: "not_found",
				},
				{
					index: 4,
					path: `${folder}b.md`,
					ok: true,
					etag: etags.get(`${folder}b.md`),
					truncated: false,
					url: `https://service.test/open#file=${encodeURIComponent(`${folder}b.md`)}`,
				},
			],
		});
		expect(await activeAdmissionStates(clientId)).toEqual([]);
	});

	it("writes content-free mcp_query lines for both tools", async () => {
		const { token } = await issueToken();
		const folder = `Batch/${crypto.randomUUID()}/`;
		await createNotes(token, [[`${folder}secret.md`, "---\ns: hidden\n---\n"]]);
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const queried = await toolResult(
			await localCallTool(token, "query_notes", {
				prefix: folder,
				where: [{ property: "s", op: "eq", value: "hidden" }],
			}),
		);
		const batch = await toolResult(
			await localCallTool(token, "read_notes", {
				items: [{ path: `${folder}secret.md` }, { path: `${folder}x.md` }],
			}),
		);
		/** UTF-8 bytes of one structured result as JSON. */
		const bytesOf = (value: unknown) =>
			new TextEncoder().encode(JSON.stringify(value)).byteLength;
		const lines = info.mock.calls
			.map(([line]) => String(line))
			.filter((line) => line.includes("mcp_query"));
		info.mockRestore();
		expect(lines).toHaveLength(2);
		for (const line of lines) {
			expect(line).not.toContain(folder);
			expect(line).not.toContain("hidden");
		}
		expect(JSON.parse(lines[0] ?? "")).toEqual({
			event: "mcp_query",
			tool: "query_notes",
			scanned: 1,
			matched: 1,
			rows: 1,
			output_bytes: bytesOf(queried.structuredContent),
		});
		expect(JSON.parse(lines[1] ?? "")).toEqual({
			event: "mcp_query",
			tool: "read_notes",
			items: 2,
			reads: 2,
			errors: 1,
			output_bytes: bytesOf(batch.structuredContent),
		});
	});

	it("refuses both tools after revocation", async () => {
		const { token, clientId } = await issueToken();
		const name = env.VAULT_OBJECT_NAME;
		if (name === undefined)
			throw new Error("VAULT_OBJECT_NAME is not configured");
		const vault = env.VAULTS.get(env.VAULTS.idFromName(name));
		await vault.revokeClient("synthetic-owner", clientId);
		for (const [name, args] of [
			["query_notes", {}],
			["read_notes", { items: [{ path: "a.md" }] }],
		] as const) {
			const refused = await postMcp(token, {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			});
			expect(refused.status, name).toBe(401);
			expect(await refused.text()).not.toContain("epoch");
		}
	});
});
