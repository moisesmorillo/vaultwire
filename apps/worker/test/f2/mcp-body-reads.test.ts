import { SELF } from "cloudflare:test";
import {
	McpReadNoteResultSchema,
	McpReadNotesResultSchema,
} from "@vaultwire/protocol";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	toolFailure,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { describe, expect, it } from "vitest";

/** UTF-8 bytes above which the Worker stores a note in R2 instead of SQLite. */
const INLINE_LIMIT = 1_000_000;

/** Default UTF-16 length of one MCP note read. */
const DEFAULT_READ_LENGTH = 1_000_000;

/** Hash exact UTF-8 bytes for the declared-blob REST upload. */
async function digestHex(bytes: Uint8Array): Promise<string> {
	return Array.from(
		new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice())),
		(byte) => byte.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * Create one note through the production `/v1` API. A note over the inline limit is sent with
 * its declared hash and size. The Worker then stores it as an R2 blob.
 */
async function putNote(restToken: string, path: string, content: string) {
	const auth = { authorization: `Bearer ${restToken}` };
	const summary = await SELF.fetch("https://service.test/v1/vault", {
		headers: auth,
	});
	const epoch = ((await summary.json()) as { epoch: string }).epoch;
	const bytes = new TextEncoder().encode(content);
	const blob = bytes.byteLength > INLINE_LIMIT;
	const response = await SELF.fetch(`https://service.test/v1/files/${path}`, {
		method: "PUT",
		headers: {
			...auth,
			"If-None-Match": "*",
			"X-Vault-Epoch": epoch,
			...(blob
				? {
						"X-Content-SHA256": await digestHex(bytes),
						"X-Content-Size": String(bytes.byteLength),
					}
				: {}),
		},
		body: bytes,
	});
	expect(response.status).toBe(201);
	await response.text();
}

/** Read one note through the MCP tool and parse a successful structured result. */
async function readNote(token: string, args: object) {
	const result = await toolResult(await callTool(token, "read_note", args));
	expect(result.isError).not.toBe(true);
	return McpReadNoteResultSchema.parse(result.structuredContent);
}

/**
 * Build a frontmatter head whose closing `---` line terminator starts at UTF-16 unit
 * `terminator`, padded by one property line.
 */
function closingAt(terminator: number, ending = "\n"): string {
	return `---\na: ${"x".repeat(terminator - 11)}\n---${ending}`;
}

/** Note body that follows every fixture head. */
const BODY = "# Body\nfirst line\n";

/** Pad a note past the inline limit with ASCII body text, or keep it inline. */
function noteOf(head: string, storage: "inline" | "blob"): string {
	const note = `${head}${BODY}`;
	return storage === "inline"
		? note
		: `${note}${"b".repeat(INLINE_LIMIT + 64 - note.length)}`;
}

/** Fixture heads and the body offset that `exclude_frontmatter` must report. */
const HEADS: [string, string, number | null][] = [
	["no frontmatter", "# Title\n", 0],
	["LF frontmatter", "---\ntitle: a\n---\n", 17],
	["CRLF frontmatter", "---\r\ntitle: a\r\n---\r\n", 20],
	["lone CR frontmatter", "---\rtitle: a\r---\r", 17],
	["... closing line", "---\ntitle: a\n...\n", 17],
	["closing terminator at 65,535", closingAt(65_535), 65_536],
	["closing terminator at 65,536", closingAt(65_536), null],
	["closing terminator at 65,537", closingAt(65_537), null],
	["CRLF split at 65,535 and 65,536", closingAt(65_535, "\r\n"), 65_537],
	["too large frontmatter", `---\n${"a: 1\n".repeat(20_000)}---\n`, null],
];

describe("read_note exclude_frontmatter", () => {
	for (const storage of ["inline", "blob"] as const)
		it.each(HEADS)(
			`reads the ${storage} body after %s`,
			async (_label, head, expected) => {
				const { token, restToken } = await issueToken();
				const path = `Body/${crypto.randomUUID()}.md`;
				const note = noteOf(head, storage);
				await putNote(restToken, path, note);
				const response = await callTool(token, "read_note", {
					path,
					exclude_frontmatter: true,
				});
				if (expected === null) {
					const failure = await toolFailure(
						response,
						expect.stringMatching(/^[0-9a-f]{32}$/) as unknown as string,
						"frontmatter_too_large",
					);
					expect(failure).not.toHaveProperty("content");
					return;
				}
				const result = await toolResult(response);
				expect(result.isError).not.toBe(true);
				const read = McpReadNoteResultSchema.parse(result.structuredContent);
				const end = Math.min(note.length, DEFAULT_READ_LENGTH);
				expect(read.body_offset).toBe(expected);
				expect(read.content === note.slice(expected, end)).toBe(true);
				expect(read.truncated).toBe(end < note.length);
				const full = await readNote(token, { path });
				expect(full).not.toHaveProperty("body_offset");
				expect(read.etag).toBe(full.etag);
			},
		);

	for (const storage of ["inline", "blob"] as const)
		it(`keeps full-note coordinates for a ${storage} window`, async () => {
			const { token, restToken } = await issueToken();
			const path = `Body/${crypto.randomUUID()}.md`;
			const head = "---\ntitle: a\n---\n";
			const note = noteOf(head, storage);
			await putNote(restToken, path, note);
			const body = head.length;
			const before = await readNote(token, {
				path,
				offset: 2,
				length: 30,
				exclude_frontmatter: true,
			});
			expect(before).toMatchObject({
				body_offset: body,
				content: note.slice(body, 32),
				truncated: true,
			});
			const inside = await readNote(token, {
				path,
				offset: body + 2,
				length: 5,
				exclude_frontmatter: true,
			});
			expect(inside).toMatchObject({
				content: note.slice(body + 2, body + 7),
				truncated: true,
			});
			const empty = await readNote(token, {
				path,
				offset: 0,
				length: 3,
				exclude_frontmatter: true,
			});
			expect(empty).toMatchObject({
				body_offset: body,
				content: "",
				truncated: true,
			});
			const late = Math.min(note.length - 4, 999_990);
			const tail = await readNote(token, {
				path,
				offset: late,
				length: 10,
				exclude_frontmatter: true,
			});
			expect(tail).toMatchObject({
				content: note.slice(late, late + 10),
				truncated: true,
			});
		});

	it("does not truncate a full inline body or an empty body", async () => {
		const { token, restToken } = await issueToken();
		const path = `Body/${crypto.randomUUID()}.md`;
		await putNote(restToken, path, "---\na: 1\n---\n");
		expect(
			await readNote(token, { path, exclude_frontmatter: true }),
		).toMatchObject({ body_offset: 13, content: "", truncated: false });
	});

	for (const storage of ["inline", "blob"] as const)
		it(`keeps the ${storage} stale ETag result without content or body_offset`, async () => {
			const { token, restToken } = await issueToken();
			const path = `Body/${crypto.randomUUID()}.md`;
			await putNote(
				restToken,
				path,
				noteOf(`---\n${"a: 1\n".repeat(20_000)}---\n`, storage),
			);
			const current = await readNote(token, { path });
			const stale = current.etag.replace(/\.(\d+)"$/, (_match, rev) => {
				return `.${Number(rev) + 7}"`;
			});
			const read = await readNote(token, {
				path,
				etag: stale,
				exclude_frontmatter: true,
			});
			expect(read.etag).toBe(current.etag);
			expect(read).not.toHaveProperty("content");
			expect(read).not.toHaveProperty("body_offset");
		});

	for (const [note, offset] of [
		["---\ntitle: a long frontmatter value\n---\nbody\n", 10],
		[`---\n${"a: 1\n".repeat(20_000)}---\n`, 0],
	] as const)
		it(`keeps today's stale truncated value with exclude_frontmatter at offset ${offset}`, async () => {
			const { token, restToken } = await issueToken();
			const path = `Body/${crypto.randomUUID()}.md`;
			await putNote(restToken, path, note);
			const current = await readNote(token, { path });
			const stale = current.etag.replace(/\.(\d+)"$/, (_match, rev) => {
				return `.${Number(rev) + 7}"`;
			});
			const plain = await readNote(token, { path, etag: stale, offset });
			const body = await readNote(token, {
				path,
				etag: stale,
				offset,
				exclude_frontmatter: true,
			});
			expect(body).toEqual(plain);
		});
});

describe("read_notes exclude_frontmatter", () => {
	it("keeps body reads distinct and reports a too-large frontmatter per item", async () => {
		const { token, restToken } = await issueToken();
		const path = `Body/${crypto.randomUUID()}.md`;
		const large = `Body/${crypto.randomUUID()}.md`;
		const note = "---\ntitle: a\n---\n# Body\n";
		await putNote(restToken, path, note);
		await putNote(restToken, large, `---\n${"a: 1\n".repeat(20_000)}---\n`);
		const result = await toolResult(
			await callTool(token, "read_notes", {
				items: [
					{ path },
					{ path, exclude_frontmatter: true },
					{ path, exclude_frontmatter: true },
					{ path: large, exclude_frontmatter: true },
					{ path, exclude_frontmatter: false },
				],
			}),
		);
		expect(result.isError).not.toBe(true);
		const { items } = McpReadNotesResultSchema.parse(result.structuredContent);
		expect(items[0]).toMatchObject({ ok: true, content: note });
		expect(items[0]).not.toHaveProperty("body_offset");
		expect(items[1]).toMatchObject({
			ok: true,
			content: "# Body\n",
			body_offset: 17,
			truncated: false,
		});
		expect(items[2]).toEqual({ index: 2, path, duplicate_of: 1 });
		expect(items[3]).toEqual({
			index: 3,
			path: large,
			ok: false,
			code: "frontmatter_too_large",
		});
		expect(items[4]).toEqual({ index: 4, path, duplicate_of: 0 });
	});
});
