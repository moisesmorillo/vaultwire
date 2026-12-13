import { env, runInDurableObject } from "cloudflare:test";
import {
	type AuthorizationContext,
	EMPTY_PAYLOAD_HASH,
	IdempotencyKeySchema,
	TextMutationIntentSchema,
	type VaultSearchRequest,
} from "@vaultwire/protocol";
import { confirmSearchMatch } from "@worker/application/search-filters";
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
}

/** One SQL statement that the search store sent to native storage. */
type RecordedStatement = { sql: string; bindings: number };

/**
 * Wrap native storage so that each `sql.exec` call appends its SQL text and binding count to
 * `statements`. Every other member forwards to the real storage unchanged.
 */
function recordingStorage(
	storage: DurableObjectStorage,
	statements: RecordedStatement[],
): DurableObjectStorage {
	const sql = new Proxy(storage.sql, {
		/** Record and forward `exec`; forward every other member bound to the real cursor owner. */
		get(target, property) {
			const value = Reflect.get(target, property);
			if (property === "exec")
				return (query: string, ...bindings: unknown[]) => {
					statements.push({ sql: query, bindings: bindings.length });
					return target.exec(query, ...bindings);
				};
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return new Proxy(storage, {
		/** Return the recording `sql`; forward every other member bound to the real storage. */
		get(target, property) {
			if (property === "sql") return sql;
			const value = Reflect.get(target, property);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/**
 * Search under a fresh read ticket. With `limits` or `statements`, run a store inside the
 * Durable Object instead of the Vault RPC: `limits` lowers its scan budgets and `statements`
 * receives every SQL statement that the store sends.
 */
async function search(
	stub: VaultStub,
	request: VaultSearchRequest,
	limits?: { candidateLimit: number; byteLimit: number },
	statements?: RecordedStatement[],
) {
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
	try {
		if (limits === undefined && statements === undefined) {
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
				statements === undefined
					? state.storage
					: recordingStorage(state.storage, statements),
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

/** FTS snippet of one path for a raw FTS expression, read straight from SQLite. */
async function rawSnippet(
	stub: VaultStub,
	expression: string,
	path: string,
): Promise<string | undefined> {
	return runInDurableObject(stub, (_instance, state) => {
		const row = state.storage.sql
			.exec<{ snippet: string }>(
				`SELECT substr(snippet(files_fts, 1, '', '', '…', 64), 1, 1024) AS snippet
				FROM files_fts WHERE files_fts MATCH ? AND path = ?`,
				expression,
				path,
			)
			.toArray()[0];
		return row?.snippet;
	});
}

/** Return the SQL statements that ask FTS membership through `json_each`. */
function membershipStatements(statements: readonly RecordedStatement[]) {
	return statements.filter((statement) => statement.sql.includes("json_each"));
}

describe("native search with a query list", () => {
	it("finds two languages in one unfiltered call with one ranked select and null matched_query", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(stub, "Docs/en.md", "# Bills\nThe invoice is due.\n", 0);
		await createText(stub, "Docs/es.md", "# Cuentas\nLa factura vence.\n", 1);
		await createText(stub, "Docs/none.md", "nothing here\n", 2);
		const statements: RecordedStatement[] = [];
		const result = await search(
			stub,
			{ query: ["invoice", "factura"], limit: 20 },
			undefined,
			statements,
		);
		const legacy = await runInDurableObject(stub, (_instance, state) =>
			state.storage.sql
				.exec(
					`SELECT files.path AS path,
						substr(snippet(files_fts, 1, '', '', '…', 64), 1, 1024) AS snippet,
						bm25(files_fts) AS score
					FROM files_fts JOIN files ON files.path = files_fts.path
					WHERE files_fts MATCH '"invoice" OR "factura"' AND files.deleted = 0
						AND files.kind = 'text' AND substr(lower(files.path), -3) = '.md'
					ORDER BY bm25(files_fts), files.path COLLATE BINARY LIMIT 20`,
				)
				.toArray(),
		);
		expect(legacy).toHaveLength(2);
		expect(
			result.results.map(({ path, snippet, score, matched_query }) => ({
				path,
				snippet,
				score,
				matched_query,
			})),
		).toEqual(legacy.map((row) => ({ ...row, matched_query: null })));
		expect(result).not.toHaveProperty("scan_limited");
		expect(result.results.every((hit) => !("heading" in hit))).toBe(true);
		expect(
			statements.filter((statement) => statement.sql.includes("MATCH")),
		).toHaveLength(1);
	});

	it("omits matched_query for a scalar query on the unfiltered and filtered paths", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(stub, "Docs/en.md", "# Bills\nThe invoice is due.\n", 0);
		await createText(stub, "Docs/odd.md", "# Odd\nab￾cd\n", 1);
		const plain = await search(stub, { query: "invoice", limit: 20 });
		expect(plain.results).toHaveLength(1);
		expect(plain.results[0]).not.toHaveProperty("matched_query");
		const filtered = await search(stub, {
			query: "invoice",
			limit: 20,
			whole_word: true,
		});
		expect(filtered.results).toHaveLength(1);
		expect(filtered.results[0]).not.toHaveProperty("matched_query");
		const undecided = await search(stub, {
			query: "ab�cd",
			limit: 20,
			whole_word: true,
		});
		expect(undecided.results).toHaveLength(1);
		expect(undecided.results[0]).not.toHaveProperty("matched_query");
	});

	it("gives a one-item list matched_query: null without filters and the term with filters", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(stub, "Docs/en.md", "# Bills\nThe invoice is due.\n", 0);
		const plain = await search(stub, { query: ["invoice"], limit: 20 });
		expect(plain.results).toMatchObject([
			{ path: "Docs/en.md", matched_query: null },
		]);
		const statements: RecordedStatement[] = [];
		const filtered = await search(
			stub,
			{ query: ["invoice", "invoice"], limit: 20, whole_word: true },
			{ candidateLimit: 1_000, byteLimit: 8_000_000 },
			statements,
		);
		expect(filtered.results).toMatchObject([
			{ path: "Docs/en.md", matched_query: "invoice" },
		]);
		expect(membershipStatements(statements)).toEqual([]);
	});

	it.each([
		[`alpha" OR "bravo`],
		[`NEAR(x`],
		[`***`],
		[`x OR y`],
		[`OR alpha`],
	])("keeps the literal %s from injecting an FTS operator", async (literal) => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(stub, "Inj/a.md", "alpha only\n", 0);
		await createText(stub, "Inj/b.md", "bravo only\n", 1);
		await createText(stub, "Inj/x.md", "x and y\n", 2);
		await createText(
			stub,
			"Inj/lit.md",
			'the alpha" OR "bravo text, NEAR(x, ***, x OR y, OR alpha\n',
			3,
		);
		for (const request of [
			{ query: [literal], limit: 20 },
			{ query: [literal, "zzzz"], limit: 20 },
			{ query: [literal, "zzzz"], limit: 20, prefix: ["Inj/"] },
		]) {
			const result = await search(stub, request);
			expect(result.results.map((hit) => hit.path)).toEqual(["Inj/lit.md"]);
		}
	});

	it("applies the decision table per candidate with one fold over member terms", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		const notes: [string, string][] = [
			["Table/confirmed.md", "# Top\nthe gamma word\n"],
			["Table/order.md", "# One\nbeta here\n# Two\nalpha here\n"],
			["Table/rejected.md", "# Ids\nid xalphay\n"],
			["Table/odd.md", "# Odd\nab￾cd\n"],
			["Table/mixed.md", "# Mix\nab￾cd and the omega word\n"],
			["Table/yolka.md", "# Tree\nid xalphay and the ёлка tree\n"],
			["Table/yolka-alpha.md", "# Tree\nthe ёлка and the alpha word\n"],
		];
		for (const [index, [path, content]] of notes.entries())
			await createText(stub, path, content, index);
		const filters = {
			limit: 20,
			prefix: ["Table/"],
			whole_word: true,
			include_heading: true,
		};
		/** Return path, matched term, and heading of each hit, sorted by path. */
		const summary = (result: Awaited<ReturnType<typeof search>>) =>
			result.results
				.map(({ path, matched_query, heading }) => ({
					path,
					matched_query,
					heading,
				}))
				.sort((left, right) => left.path.localeCompare(right.path));

		// Confirmed terms keep the note; the first confirmed term in input order wins.
		const confirmed = await search(stub, {
			...filters,
			query: ["alpha", "gamma", "beta"],
		});
		expect(summary(confirmed)).toEqual([
			{ path: "Table/confirmed.md", matched_query: "gamma", heading: "Top" },
			{ path: "Table/order.md", matched_query: "alpha", heading: "Two" },
			{ path: "Table/yolka-alpha.md", matched_query: "alpha", heading: "Tree" },
		]);
		expect(
			confirmed.results.find((hit) => hit.path === "Table/order.md")?.snippet,
		).toContain("alpha here");

		// The JavaScript fold matches елка inside ёлка, but the trigram tokenizer does not.
		const yolka = "# Tree\nid xalphay and the ёлка tree\n";
		expect(
			confirmSearchMatch(yolka, "елка", {
				wholeWord: true,
				scope: "all",
				includeHeading: false,
			}).status,
		).toBe("match");
		expect((await search(stub, { query: "елка", limit: 20 })).results).toEqual(
			[],
		);
		// So елка is absent for both ёлка notes. With alpha rejected, yolka.md drops; with alpha
		// confirmed, yolka-alpha.md keeps alpha although елка comes first.
		const absent = await search(stub, { ...filters, query: ["елка", "alpha"] });
		expect(summary(absent)).toEqual([
			{ path: "Table/order.md", matched_query: "alpha", heading: "Two" },
			{ path: "Table/yolka-alpha.md", matched_query: "alpha", heading: "Tree" },
		]);

		// An undecided member keeps the note with the FTS snippet of the combined expression,
		// unless another member term is confirmed.
		const undecided = await search(stub, {
			...filters,
			query: ["ab�cd", "omega"],
		});
		expect(summary(undecided)).toEqual([
			{ path: "Table/mixed.md", matched_query: "omega", heading: "Mix" },
			{ path: "Table/odd.md", matched_query: null, heading: null },
		]);
		expect(
			undecided.results.find((hit) => hit.path === "Table/odd.md")?.snippet,
		).toBe(await rawSnippet(stub, '"ab�cd" OR "omega"', "Table/odd.md"));
	});

	it("shares one candidate budget across the terms of a list", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		for (let index = 0; index < 5; index += 1)
			await createText(
				stub,
				`Scan/uuid-${index}.md`,
				`id 8103${index}aa x104y`,
				index,
			);
		await createText(stub, "Scan/word.md", "the 104 word", 9);
		const limited = await search(
			stub,
			{ query: ["103", "104"], limit: 20, whole_word: true },
			{ candidateLimit: 3, byteLimit: 8_000_000 },
		);
		expect(limited).toMatchObject({ results: [], scan_limited: true });
		const complete = await search(
			stub,
			{ query: ["103", "104"], limit: 20, whole_word: true },
			{ candidateLimit: 6, byteLimit: 8_000_000 },
		);
		expect(complete).toMatchObject({
			scan_limited: false,
			results: [{ path: "Scan/word.md", matched_query: "104" }],
		});
	});

	it("asks membership with at most 5 two-parameter statements over 1,000 candidates", {
		timeout: 60_000,
	}, async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await createText(stub, "Bulk/seed.md", "seed\n", 0);
		const body = "id x101y x102y x103y x104y x105y\n";
		await runInDurableObject(stub, (_instance, state) => {
			const seed = state.storage.sql
				.exec<{ rev: number; seq: number; updated_at: number; origin: string }>(
					"SELECT rev, seq, updated_at, origin FROM files WHERE path = 'Bulk/seed.md'",
				)
				.one();
			const size = new TextEncoder().encode(body).byteLength;
			for (let index = 0; index < 1_000; index += 1) {
				const path = `Bulk/note-${String(index).padStart(4, "0")}.md`;
				state.storage.sql.exec(
					`INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, deleted, updated_at, origin)
					VALUES (?, ?, ?, ?, ?, ?, 'text', ?, 0, ?, ?)`,
					path,
					path.toLowerCase(),
					seed.rev,
					seed.seq,
					"0".repeat(64),
					size,
					body,
					seed.updated_at,
					seed.origin,
				);
				state.storage.sql.exec(
					"INSERT INTO files_fts(path, content) VALUES (?, ?)",
					path,
					body,
				);
			}
		});
		const statements: RecordedStatement[] = [];
		const result = await search(
			stub,
			{
				query: ["101", "102", "103", "104", "105"],
				limit: 20,
				whole_word: true,
			},
			{ candidateLimit: 1_000, byteLimit: 8_000_000 },
			statements,
		);
		expect(result).toMatchObject({ results: [], scan_limited: false });
		const membership = membershipStatements(statements);
		expect(membership.length).toBeGreaterThan(0);
		expect(membership.length).toBeLessThanOrEqual(5);
		expect(membership.every((statement) => statement.bindings === 2)).toBe(
			true,
		);
	});
});
