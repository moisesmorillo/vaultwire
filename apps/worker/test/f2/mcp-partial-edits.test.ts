import { env, runInDurableObject } from "cloudflare:test";
import { parseETag } from "@vaultwire/protocol";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	localCallTool,
	mutationReceipt,
	partialEditReceipt,
	publishedRows,
	readNote,
	toolFailure,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Build a synthetic task note of about 17 KB with 200 open checklist lines.
 * Every line is unique, so one line text selects one task.
 */
function syntheticTaskNote(): string {
	const lines = ["# Weekly plan", ""];
	for (let index = 0; index < 200; index += 1)
		lines.push(
			`- [ ] Task ${String(index).padStart(3, "0")} review synthetic item ${"x".repeat(50)}`,
		);
	return `${lines.join("\n")}\n`;
}

/** Poll a plain condition every millisecond in the caller's own I/O context, for at most 10 s. */
async function waitFor(condition: () => boolean) {
	for (let waited = 0; !condition(); waited += 1) {
		if (waited > 10_000) throw new Error("Condition was not reached");
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
}

/** Create one note with the given content and return its path and first receipt. */
async function createNote(token: string, content: string, label: string) {
	const epoch = await currentEpoch(token);
	const path = `Agents/edits-${label}-${crypto.randomUUID()}.md`;
	const created = await mutationReceipt(
		await callTool(token, "create_note", { path, epoch, content }),
	);
	return { path, epoch, created };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("replace_in_note", () => {
	it("changes one checkbox in a 17 KB note with less than 1 KB of arguments", async () => {
		const { token } = await issueToken();
		const content = syntheticTaskNote();
		expect(new TextEncoder().encode(content).byteLength).toBeGreaterThan(
			17_000,
		);
		const { path, epoch, created } = await createNote(token, content, "ac1");
		const args = {
			path,
			etag: created.etag,
			old_string: "- [ ] Task 117 review",
			new_string: "- [x] Task 117 review",
			idempotency_key: "replace-ac1-0001",
		};
		expect(
			new TextEncoder().encode(JSON.stringify(args)).byteLength,
		).toBeLessThan(1_000);
		const response = await callTool(token, "replace_in_note", args);
		const result = await toolResult(response.clone());
		expect(Object.keys(result.structuredContent ?? {}).sort()).toEqual([
			"changes",
			"epoch",
			"etag",
		]);
		const receipt = await partialEditReceipt(response);
		expect(receipt.epoch).toBe(epoch);
		expect(parseETag(receipt.etag).rev).toBe(2);
		expect((await readNote(token, path)).content).toBe(
			content.replace("- [ ] Task 117 review", "- [x] Task 117 review"),
		);
	});

	it("refuses a missing match and an ambiguous match without a revision", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(
			token,
			"- [ ] a\n- [ ] a\n",
			"refuse",
		);
		const before = await publishedRows(path);
		const missing = await toolFailure(
			await callTool(token, "replace_in_note", {
				path,
				etag: created.etag,
				old_string: "- [ ] b",
				new_string: "- [x] b",
				idempotency_key: "replace-missing-01",
			}),
			epoch,
			"match_not_found",
		);
		expect(missing.edit_index).toBe(0);
		const ambiguous = await toolFailure(
			await callTool(token, "replace_in_note", {
				path,
				etag: created.etag,
				old_string: "- [ ] a",
				new_string: "- [x] a",
				idempotency_key: "replace-ambiguous-01",
			}),
			epoch,
			"match_not_unique",
		);
		expect(ambiguous).toMatchObject({ edit_index: 0, match_count: 2 });
		expect(await publishedRows(path)).toEqual(before);
		await partialEditReceipt(
			await callTool(token, "replace_in_note", {
				path,
				etag: created.etag,
				old_string: "- [ ] a",
				new_string: "- [x] a",
				replace_all: true,
				idempotency_key: "replace-all-0001",
			}),
		);
		expect((await readNote(token, path)).content).toBe("- [x] a\n- [x] a\n");
	});

	it("applies an edit list all or nothing", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(
			token,
			"alpha beta gamma",
			"atomic",
		);
		const before = await publishedRows(path);
		const failed = await toolFailure(
			await callTool(token, "replace_in_note", {
				path,
				etag: created.etag,
				edits: [
					{ old_string: "alpha", new_string: "ALPHA" },
					{ old_string: "delta", new_string: "DELTA" },
				],
				idempotency_key: "replace-list-fail",
			}),
			epoch,
			"match_not_found",
		);
		expect(failed.edit_index).toBe(1);
		expect(await publishedRows(path)).toEqual(before);
		await partialEditReceipt(
			await callTool(token, "replace_in_note", {
				path,
				etag: created.etag,
				edits: [
					{ old_string: "alpha", new_string: "ALPHA" },
					{ old_string: "gamma", new_string: "GAMMA" },
				],
				idempotency_key: "replace-list-ok",
			}),
		);
		expect((await readNote(token, path)).content).toBe("ALPHA beta GAMMA");
	});

	it("refuses a stale ETag with current details and no revision", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(token, "one", "stale");
		const updated = await mutationReceipt(
			await callTool(token, "update_note", {
				path,
				etag: created.etag,
				content: "one two",
			}),
		);
		const before = await publishedRows(path);
		const stale = await toolFailure(
			await callTool(token, "replace_in_note", {
				path,
				etag: created.etag,
				old_string: "one",
				new_string: "uno",
				idempotency_key: "replace-stale-01",
			}),
			epoch,
			"precondition_failed",
		);
		expect(stale).toMatchObject({ etag: updated.etag, content: "one two" });
		expect(await publishedRows(path)).toEqual(before);
	});

	it("replays a lost receipt after a later edit and rejects key reuse for another edit", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(token, "a b", "replay");
		const args = {
			path,
			etag: created.etag,
			old_string: "a",
			new_string: "A",
			idempotency_key: "replace-replay-01",
		};
		const first = await partialEditReceipt(
			await callTool(token, "replace_in_note", args),
		);
		await mutationReceipt(
			await callTool(token, "update_note", {
				path,
				etag: first.etag,
				content: "A b c",
			}),
		);
		const before = await publishedRows(path);
		expect(
			await partialEditReceipt(await callTool(token, "replace_in_note", args)),
		).toEqual({ epoch: first.epoch, etag: first.etag, replayed: true });
		expect(await publishedRows(path)).toEqual(before);
		await toolFailure(
			await callTool(token, "replace_in_note", {
				...args,
				new_string: "Z",
			}),
			epoch,
			"idempotency_mismatch",
		);
		expect(await publishedRows(path)).toEqual(before);
	});

	it("records the same feed and history shape as update_note", async () => {
		const { token, clientId } = await issueToken();
		const viaUpdate = await createNote(token, "- [ ] a\n- [ ] b\n", "hist-a");
		const viaEdit = await createNote(token, "- [ ] a\n- [ ] b\n", "hist-b");
		const updateOne = await mutationReceipt(
			await callTool(token, "update_note", {
				path: viaUpdate.path,
				etag: viaUpdate.created.etag,
				content: "- [x] a\n- [ ] b\n",
			}),
		);
		await mutationReceipt(
			await callTool(token, "update_note", {
				path: viaUpdate.path,
				etag: updateOne.etag,
				content: "- [x] a\n- [x] b ✅ 2026-12-12\n",
			}),
		);
		const editOne = await partialEditReceipt(
			await callTool(token, "replace_in_note", {
				path: viaEdit.path,
				etag: viaEdit.created.etag,
				old_string: "- [ ] a",
				new_string: "- [x] a",
				idempotency_key: "replace-history-1",
			}),
		);
		await partialEditReceipt(
			await callTool(token, "set_task", {
				path: viaEdit.path,
				etag: editOne.etag,
				task: "b",
				done: true,
				date: "2026-12-12",
				idempotency_key: "replace-history-2",
			}),
		);
		const updateRows = await publishedRows(viaUpdate.path);
		const editRows = await publishedRows(viaEdit.path);
		expect(editRows.changes).toEqual(updateRows.changes);
		expect(editRows.revisions).toEqual(updateRows.revisions);
		expect(editRows.files).toEqual(updateRows.files);
		expect(editRows.changes).toEqual([
			{ op: "put", rev: 1, origin: clientId },
			{ op: "put", rev: 2, origin: clientId },
			{ op: "put", rev: 3, origin: clientId },
		]);
		/** Drop the time member, which differs between the two notes. */
		const history = async (path: string) =>
			(
				(await toolResult(await callTool(token, "get_history", { path })))
					.structuredContent as { entries: { at?: number }[] }
			).entries.map(({ at: _at, ...entry }) => entry);
		expect(await history(viaEdit.path)).toEqual(await history(viaUpdate.path));
	});

	it("returns 412 when another revision publishes between snapshot and publish", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(
			token,
			"race base",
			"race",
		);
		const edited = new TextEncoder().encode("race BASE");
		// The spy runs inside the Durable Object. Promises must not cross I/O contexts, so each side
		// polls a plain flag with its own timers.
		const flags = { reached: false, resume: false };
		const digest = crypto.subtle.digest.bind(crypto.subtle);
		vi.spyOn(crypto.subtle, "digest").mockImplementation(
			async (algorithm, data) => {
				const bytes =
					data instanceof ArrayBuffer
						? new Uint8Array(data)
						: new Uint8Array(
								(data as ArrayBufferView).buffer,
								(data as ArrayBufferView).byteOffset,
								(data as ArrayBufferView).byteLength,
							);
				if (
					bytes.byteLength === edited.byteLength &&
					bytes.every((byte, index) => byte === edited[index])
				) {
					flags.reached = true;
					await waitFor(() => flags.resume);
				}
				return digest(algorithm, data);
			},
		);
		const pending = localCallTool(token, "replace_in_note", {
			path,
			etag: created.etag,
			old_string: "base",
			new_string: "BASE",
			idempotency_key: "replace-race-0001",
		});
		let concurrent: { etag: string } | undefined;
		try {
			await waitFor(() => flags.reached);
			concurrent = await mutationReceipt(
				await callTool(token, "update_note", {
					path,
					etag: created.etag,
					content: "race other",
				}),
			);
		} finally {
			flags.resume = true;
			// The spy wrapper that waits already runs, so restore the real digest at once.
			vi.restoreAllMocks();
		}
		const stale = await toolFailure(
			await pending,
			epoch,
			"precondition_failed",
		);
		expect(stale.etag).toBe(concurrent?.etag);
		const rows = await publishedRows(path);
		expect(rows.revisions.map((row) => row.content)).toEqual([
			"race base",
			"race other",
		]);
		expect(rows.receipts).toEqual([]);
	});

	it("requires write scope, a key, and a Markdown note path", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(token, "x y", "scope");
		const reader = await issueToken("vault:read");
		for (const [name, args] of [
			[
				"replace_in_note",
				{
					path,
					etag: created.etag,
					old_string: "x",
					new_string: "z",
					idempotency_key: "replace-scope-01",
				},
			],
			[
				"set_task",
				{
					path,
					etag: created.etag,
					task: "x",
					done: true,
					idempotency_key: "settask-scope-01",
				},
			],
		] as const) {
			const denied = await callTool(reader.token, name, args);
			expect(denied.status).toBe(403);
			expect(await denied.text()).toContain("forbidden_scope");
			const { idempotency_key: _key, ...withoutKey } = args;
			const missing = await callTool(token, name, withoutKey);
			expect(missing.status).toBe(428);
			await toolFailure(missing, epoch, "idempotency_key_required");
			await toolFailure(
				await callTool(token, name, { ...args, path: "Views/x.base" }),
				epoch,
				"invalid_request",
			);
		}
		expect((await publishedRows(path)).revisions).toHaveLength(1);
	});
});

describe("set_task", () => {
	/** Synthetic large task note with a long JSON frontmatter value and Tasks metadata. */
	const largeTaskNote = () =>
		[
			"---",
			`metadata: ${JSON.stringify({ ids: Array.from({ length: 400 }, (_, index) => `id-${index}-${"0".repeat(20)}`) })}`,
			"tags: [synthetic]",
			"---",
			"# Tasks",
			...Array.from(
				{ length: 150 },
				(_, index) =>
					`- [ ] Item ${index} 📅 2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
			),
			"- [ ] Ship release",
			"- [ ] Ship release notes ^notes-1",
			"- [ ] Duplicate",
			"- [ ] Duplicate",
			"",
		].join("\n");

	it("toggles one exact task with the Tasks date format and undoes it", async () => {
		const { token } = await issueToken();
		const content = largeTaskNote();
		expect(new TextEncoder().encode(content).byteLength).toBeGreaterThan(
			15_000,
		);
		const { path, created } = await createNote(token, content, "task");
		const done = await partialEditReceipt(
			await callTool(token, "set_task", {
				path,
				etag: created.etag,
				task: "Ship release",
				done: true,
				date: "2026-12-12",
				idempotency_key: "settask-done-01",
			}),
		);
		expect((await readNote(token, path)).content).toBe(
			content.replace(
				"- [ ] Ship release\n",
				"- [x] Ship release ✅ 2026-12-12\n",
			),
		);
		const byBlock = await partialEditReceipt(
			await callTool(token, "set_task", {
				path,
				etag: done.etag,
				block_id: "notes-1",
				done: true,
				date: "2026-12-12",
				idempotency_key: "settask-block-01",
			}),
		);
		const undone = await partialEditReceipt(
			await callTool(token, "set_task", {
				path,
				etag: byBlock.etag,
				task: "Ship release",
				done: false,
				idempotency_key: "settask-undo-01",
			}),
		);
		expect((await readNote(token, path)).content).toBe(
			content.replace(
				"- [ ] Ship release notes ^notes-1",
				"- [x] Ship release notes ✅ 2026-12-12 ^notes-1",
			),
		);
		expect(parseETag(undone.etag).rev).toBe(4);
	});

	it("toggles a task in a CRLF note and keeps every other byte, including each CRLF", async () => {
		const { token } = await issueToken();
		const content = [
			"---",
			"tags: [synthetic]",
			"---",
			"# Tasks",
			"- [ ] First item",
			"- [ ] Ship release ^ship-1",
			"- [ ] Last item",
			"",
		].join("\r\n");
		const { path, created } = await createNote(token, content, "crlf-task");
		const done = await partialEditReceipt(
			await callTool(token, "set_task", {
				path,
				etag: created.etag,
				block_id: "ship-1",
				done: true,
				date: "2026-12-12",
				idempotency_key: "settask-crlf-done-01",
			}),
		);
		const expected = content.replace(
			"- [ ] Ship release ^ship-1\r\n",
			"- [x] Ship release ✅ 2026-12-12 ^ship-1\r\n",
		);
		const afterDone = (await readNote(token, path)).content ?? "";
		expect(afterDone).toBe(expected);
		expect(afterDone.split("\r\n")).toHaveLength(content.split("\r\n").length);
		expect(afterDone.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
		await partialEditReceipt(
			await callTool(token, "set_task", {
				path,
				etag: done.etag,
				task: "Ship release",
				done: false,
				idempotency_key: "settask-crlf-undo-01",
			}),
		);
		expect((await readNote(token, path)).content).toBe(content);
	});

	it("uses the UTC date when no date is given", async () => {
		const { token } = await issueToken();
		const { path, created } = await createNote(token, "- [ ] Today\n", "utc");
		const before = new Date().toISOString().slice(0, 10);
		await partialEditReceipt(
			await callTool(token, "set_task", {
				path,
				etag: created.etag,
				task: "Today",
				done: true,
				idempotency_key: "settask-utc-0001",
			}),
		);
		const after = new Date().toISOString().slice(0, 10);
		expect([
			`- [x] Today ✅ ${before}\n`,
			`- [x] Today ✅ ${after}\n`,
		]).toContain((await readNote(token, path)).content);
	});

	it("refuses not unique, not found, contained text, and unchanged tasks without a revision", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(
			token,
			largeTaskNote(),
			"task-refuse",
		);
		const before = await publishedRows(path);
		/** Call set_task at the created ETag with one selector and state. */
		const attempt = (selector: object, done: boolean, key: string) =>
			callTool(token, "set_task", {
				path,
				etag: created.etag,
				...selector,
				done,
				idempotency_key: key,
			});
		expect(
			await toolFailure(
				await attempt({ task: "Duplicate" }, true, "settask-dup-0001"),
				epoch,
				"task_not_unique",
			),
		).toMatchObject({ match_count: 2 });
		await toolFailure(
			await attempt({ task: "Ship" }, true, "settask-part-0001"),
			epoch,
			"task_not_found",
		);
		await toolFailure(
			await attempt({ block_id: "absent-1" }, true, "settask-miss-0001"),
			epoch,
			"task_not_found",
		);
		await toolFailure(
			await attempt({ task: "Ship release" }, false, "settask-same-0001"),
			epoch,
			"task_unchanged",
		);
		expect(await publishedRows(path)).toEqual(before);
	});
});

describe("read_section", () => {
	/** Synthetic note with nested and repeated headings and non-BMP text. */
	const sectionNote = [
		"# Plan 🙂",
		"intro",
		"## Today",
		"- [ ] a",
		"### Detail",
		"𝒳 detail",
		"## Later",
		"- [ ] b",
		"## Dup",
		"## Dup",
		"",
	].join("\n");

	it("returns the section text, its UTF-16 range, and the ETag that a read_note range repeats", async () => {
		const { token } = await issueToken();
		const { path, epoch, created } = await createNote(
			token,
			sectionNote,
			"section",
		);
		const result = await toolResult(
			await callTool(token, "read_section", {
				path,
				heading: "Today",
				include_url: false,
			}),
		);
		expect(result.isError).not.toBe(true);
		expect(result.content).toEqual([]);
		const offset = sectionNote.indexOf("## Today");
		const length = sectionNote.indexOf("## Later") - offset;
		expect(result.structuredContent).toEqual({
			epoch,
			path,
			etag: created.etag,
			heading: "Today",
			content: sectionNote.slice(offset, offset + length),
			range: { offset, length },
		});
		const ranged = await toolResult(
			await callTool(token, "read_note", {
				path,
				etag: created.etag,
				offset,
				length,
				include_url: false,
			}),
		);
		expect(ranged.structuredContent).toMatchObject({
			etag: created.etag,
			content: sectionNote.slice(offset, offset + length),
		});
		const shallow = await toolResult(
			await callTool(token, "read_section", {
				path,
				heading: "## Today",
				include_subheadings: false,
				include_url: false,
			}),
		);
		expect(shallow.structuredContent).toMatchObject({
			content: "## Today\n- [ ] a\n",
		});
	});

	it("returns a CRLF section range that a read_note range repeats", async () => {
		const { token } = await issueToken();
		const crlfNote = [
			"# Plan",
			"intro",
			"## Today",
			"- [ ] a",
			"### Detail",
			"detail",
			"## Later",
			"- [ ] b",
			"",
		].join("\r\n");
		const { path, created } = await createNote(token, crlfNote, "crlf-sect");
		const offset = crlfNote.indexOf("## Today");
		const length = crlfNote.indexOf("## Later") - offset;
		const result = await toolResult(
			await callTool(token, "read_section", {
				path,
				heading: "Today",
				include_url: false,
			}),
		);
		expect(result.isError).not.toBe(true);
		expect(result.structuredContent).toMatchObject({
			etag: created.etag,
			content: "## Today\r\n- [ ] a\r\n### Detail\r\ndetail\r\n",
			range: { offset, length },
		});
		const ranged = await toolResult(
			await callTool(token, "read_note", {
				path,
				etag: created.etag,
				offset,
				length,
				include_url: false,
			}),
		);
		expect(ranged.structuredContent).toMatchObject({
			etag: created.etag,
			content: crlfNote.slice(offset, offset + length),
		});
		const shallow = await toolResult(
			await callTool(token, "read_section", {
				path,
				heading: "Today",
				include_subheadings: false,
				include_url: false,
			}),
		);
		expect(shallow.structuredContent).toMatchObject({
			content: "## Today\r\n- [ ] a\r\n",
			range: { offset, length: "## Today\r\n- [ ] a\r\n".length },
		});
	});

	it("reports absent and repeated headings with their codes", async () => {
		const { token } = await issueToken();
		const { path, epoch } = await createNote(token, sectionNote, "sect-err");
		await toolFailure(
			await callTool(token, "read_section", { path, heading: "Missing" }),
			epoch,
			"heading_not_found",
		);
		expect(
			await toolFailure(
				await callTool(token, "read_section", { path, heading: "Dup" }),
				epoch,
				"heading_not_unique",
			),
		).toMatchObject({ match_count: 2 });
		await toolFailure(
			await callTool(token, "read_section", {
				path: "Agents/absent-section.md",
				heading: "Today",
			}),
			epoch,
			"not_found",
		);
	});
});

/**
 * Read the stored receipt row body for one key and the receipt logical payload counter.
 * The test compares them before and after a replay to prove that a replay stores nothing new.
 */
async function storedReceipt(key: string) {
	const name = env.VAULT_OBJECT_NAME;
	if (name === undefined)
		throw new Error("VAULT_OBJECT_NAME is not configured");
	const vault = env.VAULTS.get(env.VAULTS.idFromName(name));
	return runInDurableObject(vault, (_instance, state) => ({
		bodies: state.storage.sql
			.exec("SELECT body FROM receipts WHERE key = ?", key)
			.toArray()
			.map((row) => String(row.body)),
		bytes: state.storage.sql
			.exec("SELECT value FROM meta WHERE key = 'history_receipts_bytes'")
			.toArray()
			.map((row) => String(row.value)),
	}));
}

describe("partial edit change evidence", () => {
	/** Synthetic note with frontmatter, one heading, one open task, and two replaceable words. */
	const NOTE =
		"---\ncreated: 2026-01-31\nsource: test\n---\n# Log\n- [ ] Ship it\nalpha and alpha\n";

	/** The three partial-edit calls and the region text that each one must report. */
	const calls = (path: string) => [
		{
			name: "replace_in_note",
			args: {
				path,
				old_string: "alpha",
				new_string: "ZEBRA-EVIDENCE",
				replace_all: true,
				idempotency_key: `evidence-replace-${crypto.randomUUID()}`,
			},
			regionText: "ZEBRA-EVIDENCE",
			matches: 2,
		},
		{
			name: "set_task",
			args: {
				path,
				task: "Ship it",
				done: true,
				date: "2026-01-31",
				idempotency_key: `evidence-task-${crypto.randomUUID()}`,
			},
			regionText: "- [x] Ship it ✅ 2026-01-31",
			matches: 1,
		},
		{
			name: "append_under_heading",
			args: {
				path,
				heading: "Log",
				text: "APPENDED-EVIDENCE",
				idempotency_key: `evidence-append-${crypto.randomUUID()}`,
			},
			regionText: "APPENDED-EVIDENCE",
			matches: 1,
		},
	];

	it("returns changes in structuredContent and only their counts and ranges in text", async () => {
		const { token } = await issueToken();
		const { path } = await createNote(token, NOTE, "evidence");
		for (const call of calls(path)) {
			const before = await readNote(token, path);
			const response = await callTool(token, call.name, {
				...call.args,
				etag: before.etag,
			});
			const text = textOf(await toolResult(response.clone()));
			const output = await partialEditReceipt(response);
			expect(output.replayed, call.name).toBeUndefined();
			expect(text, call.name).not.toContain(call.regionText);
			expect(text, call.name).not.toContain('"changes"');
			expect(JSON.parse(text.split("\n")[0] ?? ""), call.name).toEqual({
				epoch: output.epoch,
				etag: output.etag,
			});
			const ranges = (output.changes?.[0]?.regions ?? [])
				.map((region) => `offset ${region.offset} length ${region.length}`)
				.join(", ");
			expect(text, call.name).toContain(
				`edit 0: match_count ${call.matches}, ${call.matches} region${call.matches === 1 ? "" : "s"}: ${ranges}`,
			);
			const [change] = output.changes ?? [];
			expect(change, call.name).toMatchObject({
				edit_index: 0,
				match_count: call.matches,
			});
			expect(change?.regions, call.name).toHaveLength(call.matches);
			const after = await readNote(token, path);
			expect(after.etag).toBe(output.etag);
			for (const region of change?.regions ?? []) {
				expect(region.text, call.name).toBe(call.regionText);
				expect(
					after.content?.slice(region.offset, region.offset + region.length),
					call.name,
				).toBe(region.text);
			}
		}
	});

	it("replays with replayed true and no changes, and keeps the stored receipt bytes", async () => {
		const { token } = await issueToken();
		const { path } = await createNote(token, NOTE, "evidence-replay");
		for (const call of calls(path)) {
			const before = await readNote(token, path);
			const args = { ...call.args, etag: before.etag };
			const first = await partialEditReceipt(
				await callTool(token, call.name, args),
			);
			expect(first.changes, call.name).toBeDefined();
			const stored = await storedReceipt(args.idempotency_key);
			expect(stored.bodies, call.name).toHaveLength(1);
			expect(
				Object.keys(JSON.parse(stored.bodies[0] ?? "{}")).sort(),
				call.name,
			).toEqual(["deleted", "etag", "hash", "path", "seq", "size"]);
			const replay = await partialEditReceipt(
				await callTool(token, call.name, args),
			);
			expect(replay, call.name).toEqual({
				epoch: first.epoch,
				etag: first.etag,
				replayed: true,
			});
			expect(await storedReceipt(args.idempotency_key), call.name).toEqual(
				stored,
			);
		}
	});

	it("keeps the strict update_note receipt, also on a replay", async () => {
		const { token } = await issueToken();
		const { path, created } = await createNote(token, NOTE, "evidence-update");
		const args = {
			path,
			etag: created.etag,
			content: "rewritten",
			idempotency_key: `evidence-update-${crypto.randomUUID()}`,
		};
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const result = await toolResult(
				await callTool(token, "update_note", args),
			);
			expect(Object.keys(result.structuredContent ?? {}).sort()).toEqual([
				"epoch",
				"etag",
			]);
			expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
		}
	});

	it("lists the change evidence output schema only for the three partial-edit tools", async () => {
		const { token } = await issueToken();
		const listed = (await (
			await postMcp(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })
		).json()) as {
			result?: {
				tools?: {
					name: string;
					outputSchema?: { properties?: Record<string, unknown> };
				}[];
			};
		};
		/** Return the sorted output schema property names of one listed tool. */
		const properties = (name: string) =>
			Object.keys(
				listed.result?.tools?.find((tool) => tool.name === name)?.outputSchema
					?.properties ?? {},
			).sort();
		for (const name of ["append_under_heading", "replace_in_note", "set_task"])
			expect(properties(name), name).toEqual([
				"changes",
				"epoch",
				"etag",
				"replayed",
			]);
		for (const name of ["create_note", "update_note", "append_to_note"])
			expect(properties(name), name).toEqual(["epoch", "etag"]);
	});
});

/** Return the single text block of a tool result. */
function textOf(result: { content: readonly unknown[] }): string {
	const [block] = result.content;
	return typeof block === "object" &&
		block !== null &&
		"text" in block &&
		typeof block.text === "string"
		? block.text
		: "";
}
