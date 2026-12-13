import { env, runInDurableObject } from "cloudflare:test";
import {
	type AuthorizationContext,
	EMPTY_PAYLOAD_HASH,
	IdempotencyKeySchema,
	type SearchRequest,
	TextMutationIntentSchema,
} from "@vaultwire/protocol";
import { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import { SqliteSearchStore } from "@worker/infrastructure/sqlite/search";
import { describe, expect, it } from "vitest";

/** Writer and reader identity for the synthetic search vault. */
const context: AuthorizationContext = {
	client_id: "search-filter-client",
	grant_id: "search-filter-grant",
	scopes: ["vault:read", "vault:write", "vault:delete"],
};

/** Native Vault stub type used by the helpers. */
type VaultStub = ReturnType<typeof env.VAULTS.get>;

/** Read the current vault epoch through the native authority. */
async function epochOf(stub: VaultStub): Promise<string> {
	const current = await stub.getCurrentEpoch(context, "put");
	if (!current.ok) throw new Error(current.failure.kind);
	return current.current_epoch;
}

/** Create one note through the real admission and mutation owners. */
async function createText(
	stub: VaultStub,
	path: string,
	content: string,
	index: number,
): Promise<void> {
	const bytes = new TextEncoder().encode(content);
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	const intent = TextMutationIntentSchema.parse({
		op: "put",
		epoch: await epochOf(stub),
		paths: [path],
		precondition: { kind: "absent" },
		payload_hash: Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join(""),
		size: bytes.byteLength,
	});
	const key = IdempotencyKeySchema.parse(`filter-put-${index}-0000`);
	const reservation = await stub.beginMutation(
		context,
		{
			op: intent.op,
			epoch: intent.epoch,
			paths: intent.paths,
			precondition: intent.precondition,
		},
		key,
	);
	if (!reservation.ok) throw new Error(reservation.failure.kind);
	const authorized = await stub.authorize(
		context,
		intent,
		reservation.lease.admission_id,
	);
	if (!authorized.ok) throw new Error(authorized.failure.kind);
	const result = await stub.commitText(
		context,
		intent,
		authorized.ticket.id,
		content,
		key,
	);
	if (!result.ok) throw new Error(result.failure.kind);
}

/**
 * Search under a fresh read ticket. With `limits`, run a store with lower scan budgets inside the
 * Durable Object instead of the Vault RPC.
 */
async function search(
	stub: VaultStub,
	request: SearchRequest,
	limits?: { candidateLimit: number; byteLimit: number },
) {
	const authorized = await stub.authorize(context, {
		op: "read",
		paths: [],
		precondition: { kind: "none" },
		payload_hash: EMPTY_PAYLOAD_HASH,
		size: 0,
	});
	if (!authorized.ok) throw new Error(authorized.failure.kind);
	try {
		if (limits === undefined) {
			const response = await stub.search(
				context,
				request,
				authorized.ticket.id,
			);
			if (!response.ok) throw new Error(response.failure.kind);
			return response.body;
		}
		return await runInDurableObject(stub, (_instance, state) =>
			new SqliteSearchStore(
				state.storage,
				new SqliteAdmissionAuthority(state.storage, {
					now: Date.now,
					newTicketId: () => "0".repeat(32),
				}),
				limits,
			).search(context, request, authorized.ticket.id),
		);
	} finally {
		await stub.finishAdmission(context, authorized.ticket.id, "settled");
	}
}

/** Seed a folder with word hits, UUID-only hits, a frontmatter-only hit, and an outside note. */
async function seedIssueNotes(stub: VaultStub) {
	const notes: [string, string][] = [
		["Projects/Alpha/issue.md", "# Status\n## Open\nIssue 103 is open.\n"],
		[
			"Projects/Alpha/uuid.md",
			"id: 9f1c1036-2b7e-4a4d-8103-aa55e0c3b710\nref 1103 and 1030\n",
		],
		["Projects/Alpha/front.md", "---\nticket: 103\n---\n# Body\nnothing\n"],
		["Projects/Beta/other.md", "Issue 103 lives elsewhere.\n"],
		["Projects/Alpha/canvas.canvas", "103"],
	];
	for (const [index, [path, content]] of notes.entries())
		await createText(stub, path, content, index);
}

describe("filtered native search", () => {
	it("returns only whole-word hits inside the prefix with headings and no UUID matches", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await seedIssueNotes(stub);
		const result = await search(stub, {
			query: "103",
			limit: 20,
			prefix: ["Projects/Alpha/"],
			whole_word: true,
			include_heading: true,
		});
		expect(result.scan_limited).toBe(false);
		expect(
			result.results
				.map(({ path, heading }) => ({ path, heading }))
				.sort((left, right) => left.path.localeCompare(right.path)),
		).toEqual([
			{ path: "Projects/Alpha/front.md", heading: null },
			{ path: "Projects/Alpha/issue.md", heading: "Open" },
		]);
		const issue = result.results.find(
			(hit) => hit.path === "Projects/Alpha/issue.md",
		);
		expect(issue?.snippet).toContain("Issue 103 is open.");
		const body = await search(stub, {
			query: "103",
			limit: 20,
			prefix: ["Projects/Alpha/", "Projects/Beta/"],
			whole_word: true,
			scope: "body",
		});
		expect(body.results.map((hit) => hit.path).sort()).toEqual([
			"Projects/Alpha/issue.md",
			"Projects/Beta/other.md",
		]);
		expect(body.results[0]).not.toHaveProperty("heading");
	});

	it("returns a body-scope snippet without the frontmatter of a short note", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(
			stub,
			"Projects/Alpha/short.md",
			"---\nid: 9f1c1036-2b7e-4a4d-8103-aa55e0c3b710\n---\nIssue 103 is open.\n",
			0,
		);
		const result = await search(stub, {
			query: "103",
			limit: 20,
			prefix: ["Projects/Alpha/"],
			whole_word: true,
			scope: "body",
		});
		expect(
			result.results.map(({ path, snippet }) => ({ path, snippet })),
		).toEqual([
			{ path: "Projects/Alpha/short.md", snippet: "…Issue 103 is open.\n" },
		]);
	});

	it("keeps the unfiltered request on the legacy query and result shape", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await seedIssueNotes(stub);
		const result = await search(stub, { query: "103", limit: 20 });
		const legacy = await runInDurableObject(stub, (_instance, state) =>
			state.storage.sql
				.exec(
					`SELECT files.path AS path, files.rev AS rev,
						substr(snippet(files_fts, 1, '', '', '…', 64), 1, 1024) AS snippet,
						bm25(files_fts) AS score
					FROM files_fts JOIN files ON files.path = files_fts.path
					WHERE files_fts MATCH '"103"' AND files.deleted = 0 AND files.kind = 'text'
						AND substr(lower(files.path), -3) = '.md'
					ORDER BY bm25(files_fts), files.path COLLATE BINARY LIMIT 20`,
				)
				.toArray(),
		);
		expect(
			result.results.map(({ path, snippet, score }) => ({
				path,
				snippet,
				score,
			})),
		).toEqual(
			legacy.map(({ path, snippet, score }) => ({ path, snippet, score })),
		);
		expect(result).not.toHaveProperty("scan_limited");
		expect(result.results.every((hit) => !("heading" in hit))).toBe(true);
		expect(
			await search(stub, {
				query: "103",
				limit: 20,
				whole_word: false,
				scope: "all",
				include_heading: false,
			}),
		).toEqual(result);
	});

	it("stops at the candidate budget and reports scan_limited", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		for (let index = 0; index < 5; index += 1)
			await createText(
				stub,
				`Scan/uuid-${index}.md`,
				`id 8103${index}aa`,
				index,
			);
		await createText(stub, "Scan/word.md", "the 103 word", 9);
		const limited = await search(
			stub,
			{ query: "103", limit: 20, whole_word: true },
			{ candidateLimit: 3, byteLimit: 8_000_000 },
		);
		expect(limited.scan_limited).toBe(true);
		const complete = await search(
			stub,
			{ query: "103", limit: 20, whole_word: true },
			{ candidateLimit: 6, byteLimit: 8_000_000 },
		);
		expect(complete).toMatchObject({ scan_limited: false });
		expect(complete.results.map((hit) => hit.path)).toEqual(["Scan/word.md"]);
	});

	it("stops at the body byte budget and reports scan_limited", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		for (let index = 0; index < 4; index += 1)
			await createText(
				stub,
				`Bytes/uuid-${index}.md`,
				`${"pad ".repeat(250)}id 8103${index}aa`,
				index,
			);
		const limited = await search(
			stub,
			{ query: "103", limit: 20, whole_word: true },
			{ candidateLimit: 1_000, byteLimit: 2_500 },
		);
		expect(limited).toMatchObject({ results: [], scan_limited: true });
		expect(
			await search(
				stub,
				{ query: "103", limit: 20, whole_word: true },
				{ candidateLimit: 1_000, byteLimit: 8_000 },
			),
		).toMatchObject({ results: [], scan_limited: false });
	});

	it("stops scanning when it has enough confirmed hits", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		for (let index = 0; index < 4; index += 1)
			await createText(stub, `Many/word-${index}.md`, "the 103 word", index);
		expect(
			await search(
				stub,
				{ query: "103", limit: 2, whole_word: true },
				{ candidateLimit: 2, byteLimit: 8_000_000 },
			),
		).toMatchObject({ scan_limited: false, results: [{}, {}] });
	});

	it.each([
		["café", "café"],
		["café", "cafe\u0301"],
		["CAFÉ", "café"],
		["cafe\u0301", "CAFÉ"],
		["λογος", "ΛΟΓΟΣ"],
		["ΛΟΓΟΣ", "λογος"],
		["µm unit", "μm unit"],
		["ёлка", "ЁЛКА"],
		["ЁЛКА", "ёлка"],
	])(
		"keeps every FTS hit for query %s in %s when a filter is set",
		async (query, word) => {
			const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
			await createText(stub, "Fold/hit.md", `# Words\nthe ${word} here\n`, 0);
			const plain = await search(stub, { query, limit: 20 });
			expect(plain.results.map((hit) => hit.path)).toEqual(["Fold/hit.md"]);
			const filtered = await search(stub, {
				query,
				limit: 20,
				prefix: ["Fold/"],
				include_heading: true,
			});
			expect(filtered).toMatchObject({
				scan_limited: false,
				results: [{ path: "Fold/hit.md", heading: "Words" }],
			});
		},
	);

	it("keeps an FTS hit that the JavaScript fold cannot place, with the FTS snippet", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(stub, "Fold/odd.md", "# Odd\nab\ufffecd\n", 0);
		const plain = await search(stub, { query: "ab\ufffdcd", limit: 20 });
		expect(plain.results.map((hit) => hit.path)).toEqual(["Fold/odd.md"]);
		const filtered = await search(stub, {
			query: "ab\ufffdcd",
			limit: 20,
			whole_word: true,
			include_heading: true,
		});
		expect(filtered.results).toEqual([{ ...plain.results[0], heading: null }]);
	});

	it("confirms a full 8,000,000-byte scan budget inside the time bound", {
		timeout: 120_000,
	}, async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		// Every note holds `103` only inside longer words, so the whole-word check reads each
		// body to the end. Half of the notes are ASCII and half need the non-ASCII fold.
		const ascii = "id x103y and z1030 ".repeat(52_000);
		const accented = "id é103ü and ñ1030 ".repeat(45_000);
		const notes = [
			ascii,
			accented,
			ascii,
			accented,
			ascii,
			accented,
			ascii,
			accented,
		];
		let bytes = 0;
		for (const [index, content] of notes.entries()) {
			bytes += new TextEncoder().encode(content).byteLength;
			await createText(stub, `Scan/note-${index}.md`, content, index);
		}
		expect(bytes).toBeLessThanOrEqual(8_000_000);
		expect(bytes).toBeGreaterThan(7_500_000);
		const started = performance.now();
		const result = await search(stub, {
			query: "103",
			limit: 20,
			whole_word: true,
		});
		const elapsed = performance.now() - started;
		console.info(
			JSON.stringify({
				event: "filtered_scan_budget",
				bytes,
				elapsed_ms: Math.round(elapsed),
			}),
		);
		expect(result).toMatchObject({ results: [], scan_limited: false });
		expect(elapsed).toBeLessThan(20_000);
	});
});
