import {
	formatETag,
	MemoryRecallResultSchema,
	memoryQueryTerms,
} from "@vaultwire/protocol";
import {
	decideMemoryRecallAdmission,
	foldMemoryText,
	joinMemorySemanticHits,
	MEMORY_RRF_K,
	type MemoryRecallCandidate,
	type MemoryRecallKind,
	type MemoryRecallSessionCounts,
	memoryRecallDeadline,
	memoryRecallSnippet,
	packHostRecalls,
	rankMemoryRecall,
	unpackHostRecalls,
} from "@worker/application/memory-recall";
import {
	LITERAL_SET,
	NEIGHBOUR_SET,
	type RecallPromptSet,
	SEMANTIC_SET,
} from "@worker/test-fixtures/recall-prompts";
import { describe, expect, it } from "vitest";

/** Fixture epoch of the candidates. */
const EPOCH = "0123456789abcdef0123456789abcdef";

/** Canonical UUIDv7 memory ID number `n`. */
function id(n: number): string {
	return `0193b8a2-7c4e-7d10-8f00-${n.toString(16).padStart(12, "0")}`;
}

/** One project candidate. Tests change what they need. */
function row(
	n: number,
	condition: string,
	conclusion: string,
	overrides: Partial<MemoryRecallCandidate> = {},
): MemoryRecallCandidate {
	return {
		memoryId: id(n),
		scope: "project",
		scopeLabel: "github.com/Org/Repo",
		epoch: EPOCH,
		rev: 1,
		condition,
		conclusion,
		...overrides,
	};
}

/** Memory IDs of the project `hits` (candidate index and score) that join for `query`. */
function joined(
	query: string,
	candidates: MemoryRecallCandidate[],
	hits: readonly (readonly [index: number, score: number])[],
): string[] {
	return joinMemorySemanticHits(memoryQueryTerms(query), candidates, {
		project: hits.flatMap(([index, score]) => {
			const found = candidates[index];
			return found
				? [
						{
							vectorId: `vector-${index}`,
							score,
							metadata: {
								memory_id: found.memoryId,
								rev: found.rev,
								epoch: found.epoch,
							},
						},
					]
				: [];
		}),
		general: [],
	});
}

/** Rank `candidates` for `query` and return the memory IDs in order. The default is deliberate. */
function ranked(
	query: string,
	candidates: MemoryRecallCandidate[],
	semantic: string[] = [],
	kind: MemoryRecallKind = "deliberate",
): string[] {
	return rankMemoryRecall(
		memoryQueryTerms(query),
		candidates,
		semantic,
		kind,
	).map((candidate) => candidate.memoryId);
}

describe("foldMemoryText", () => {
	it("removes accents and case", () => {
		expect(foldMemoryText("Configuración ÚNICA")).toBe("configuracion unica");
	});
});

describe("rankMemoryRecall in English", () => {
	const rows = [
		row(1, "When the worker tests run", "Use the local Workers runtime."),
		row(2, "When a protocol shape changes", "Define it once with Zod."),
		row(3, "When the release runs", "Merge the Release Please pull request."),
	];

	it("returns the rows that match content words, most matches first", () => {
		expect(ranked("worker tests runtime release", rows)).toEqual([
			id(1),
			id(3),
		]);
	});

	it("returns no row when no term matches", () => {
		expect(ranked("database migration", rows)).toEqual([]);
	});

	it("matches whole words only", () => {
		expect(ranked("work", rows)).toEqual([]);
	});
});

describe("rankMemoryRecall in Spanish", () => {
	const rows = [
		row(1, "Cuando cambia la configuración", "Ejecuta bun run check antes."),
		row(2, "Cuando falla la sincronización", "Revisa el ETag observado."),
	];

	it("matches with and without accents", () => {
		expect(ranked("configuracion", rows)).toEqual([id(1)]);
		expect(ranked("sincronización ETag", rows)).toEqual([id(2)]);
	});
});

describe("rankMemoryRecall exact identifiers", () => {
	it("ranks a single exact identifier match first", () => {
		const rows = [
			row(1, "When the memory recall route runs", "Recall reads the registry."),
			row(2, "When MEMORY_ENABLED is unset", "The memory route is off."),
		];
		expect(ranked("memory recall route registry MEMORY_ENABLED", rows)).toEqual(
			[id(2), id(1)],
		);
	});

	it("matches an identifier case-sensitively and as a whole token", () => {
		const rows = [
			row(1, "OAB-761 is another task", "It is not this one."),
			row(2, "oab-76 in lower case", "Not an exact identifier."),
			row(3, "Task OAB-76 owns memory", "It adds recall."),
			row(4, "When the task is OAB-76.", "A sentence can end after it."),
		];
		expect(ranked("OAB-76", rows)).toEqual([id(3), id(4)]);
	});

	it("ranks a project exception above a general rule on an exact tie", () => {
		const rows = [
			row(1, "When normalizeGitRemote runs", "Use the general rule.", {
				scope: "general",
				scopeLabel: "general",
			}),
			row(2, "When normalizeGitRemote runs", "Use the project exception."),
		];
		expect(ranked("normalizeGitRemote", rows)).toEqual([id(2), id(1)]);
	});

	it("ranks more identifier matches first", () => {
		const rows = [
			row(1, "When normalizeGitRemote runs", "Check it."),
			row(2, "When normalizeGitRemote and memoryRoleForScopes run", "Check."),
		];
		expect(ranked("normalizeGitRemote memoryRoleForScopes", rows)).toEqual([
			id(2),
			id(1),
		]);
	});

	it("keeps every exact match when three or fewer exist", () => {
		const rows = [1, 2, 3, 4].map((n) =>
			row(n, n === 4 ? "Unrelated" : "When TS2345 appears", "Fix the type."),
		);
		expect(ranked("TS2345", rows)).toEqual([id(1), id(2), id(3)]);
	});
});

describe("rankMemoryRecall ties and limits", () => {
	it("ranks the lower memory ID first on a full tie", () => {
		const rows = [9, 3, 5].map((n) => row(n, "When tests run", "Run them."));
		expect(ranked("tests", rows)).toEqual([id(3), id(5), id(9)]);
	});

	it("returns at most three rows", () => {
		const rows = [1, 2, 3, 4, 5].map((n) => row(n, "When tests run", "Run."));
		expect(ranked("tests", rows)).toHaveLength(3);
	});

	it("keeps one row per memory ID", () => {
		const rows = [
			row(1, "When tests run", "Run."),
			row(1, "When tests run", "Run."),
		];
		expect(ranked("tests", rows)).toEqual([id(1)]);
	});
});

describe("rankMemoryRecall reciprocal rank fusion", () => {
	it(`fuses the literal and semantic lists with k = ${MEMORY_RRF_K}`, () => {
		const rows = [
			row(1, "When tests run", "Run them all."),
			row(2, "When tests run", "Run them."),
			row(3, "Pruebas lentas", "Usa el modo rápido."),
		];
		// Literal: 1 and 2 (tie, lower ID first). Semantic: 3, then 2.
		// 1: 1/61. 2: 1/62 + 1/62. 3: 1/61.
		expect(ranked("tests", rows, [id(3), id(2)])).toEqual([
			id(2),
			id(1),
			id(3),
		]);
	});

	it("keeps exact identifier matches above fused rows", () => {
		const rows = [
			row(1, "When TS2345 appears", "Fix the type."),
			row(2, "When tests fail", "Read the log."),
		];
		expect(ranked("TS2345 tests", rows, [id(2)])).toEqual([id(1), id(2)]);
	});

	it("ignores a semantic ID without a candidate row", () => {
		const rows = [row(1, "When tests run", "Run them.")];
		expect(ranked("tests", rows, [id(7)])).toEqual([id(1)]);
	});
});

describe("rankMemoryRecall precision", () => {
	const rows = [
		row(1, "When the nightly import runs", "Pause the partner sync."),
		row(2, "When the partner sync fails", "Read the import log."),
	];

	it("needs two words for an automatic recall without an identifier", () => {
		expect(ranked("nightly build", rows, [], "automatic")).toEqual([]);
		expect(ranked("nightly partner", rows, [], "automatic")).toEqual([id(1)]);
		// One word in two forms is one word.
		expect(ranked("nightly Nightly", rows, [], "automatic")).toEqual([]);
	});

	it("accepts one word with a semantic rank, and a semantic rank alone", () => {
		expect(ranked("nightly build", rows, [id(1)], "automatic")).toEqual([
			id(1),
		]);
		expect(ranked("cron job", rows, [id(2)], "automatic")).toEqual([id(2)]);
	});

	it("ranks a word and a semantic rank above a better semantic rank alone", () => {
		// 1: 1/61 + 1/62. 2: 1/61.
		expect(ranked("nightly build", rows, [id(2), id(1)], "automatic")).toEqual([
			id(1),
			id(2),
		]);
	});

	it("keeps an identifier match in the literal list of the fusion", () => {
		const mixed = [
			row(1, "When TS2345 appears", "Fix the type."),
			row(2, "When tests run", "Run them."),
			row(3, "Pruebas lentas", "Usa el modo rápido."),
		];
		// Literal: 1, then 2. Semantic: 3. 2: 1/62. 3: 1/61.
		expect(ranked("TS2345 tests", mixed, [id(3)], "deliberate")).toEqual([
			id(1),
			id(3),
			id(2),
		]);
	});

	it("accepts one identifier", () => {
		const named = [row(3, "When TS2345 appears", "Fix the type.")];
		expect(ranked("TS2345 build", named, [], "automatic")).toEqual([id(3)]);
	});

	it("keeps one word as a valid deliberate query", () => {
		expect(ranked("nightly", rows, [], "deliberate")).toEqual([id(1)]);
	});

	it("keeps one word for a work recall, because an SQLSTATE code is one word", () => {
		const coded = [row(4, "When Postgres gives 42P01", "Run the migrations.")];
		expect(ranked("42P01", coded, [], "work")).toEqual([id(4)]);
	});

	/** Automatic results of `set` as fact indexes, with the measured semantic ranks or without. */
	const recalls = (set: RecallPromptSet, withMeaning: boolean) => {
		const facts = set.facts.map(([condition, conclusion], index) =>
			row(index, condition, conclusion),
		);
		return set.prompts.map(({ prompt, query, fact, semantic = [] }) => ({
			prompt,
			fact,
			found: ranked(
				query,
				facts,
				withMeaning ? semantic.map(id) : [],
				"automatic",
			),
		}));
	};
	/** Number of related prompts whose fact is in the result. */
	const kept = (results: ReturnType<typeof recalls>) =>
		results.filter(
			({ fact, found }) => fact !== null && found.includes(id(fact)),
		).length;
	/** Unrelated prompts that get a memory. */
	const noisy = (results: ReturnType<typeof recalls>) =>
		results
			.filter(({ fact, found }) => fact === null && found.length > 0)
			.map(({ prompt }) => prompt);

	it("gives at most one of twelve unrelated prompts a memory", () => {
		expect(noisy(recalls(LITERAL_SET, false))).toEqual([
			"Write a short email to our partner to move the meeting to Friday",
		]);
		expect(noisy(recalls(SEMANTIC_SET, true))).toEqual([]);
	});

	it("finds the fact of each related prompt with the search by meaning", () => {
		expect(kept(recalls(SEMANTIC_SET, true))).toBe(16);
	});

	/** Results of {@link NEIGHBOUR_SET} as fact indexes, with the measured scores. */
	const nextToFiles = (kind: MemoryRecallKind) => {
		const facts = NEIGHBOUR_SET.facts.map(([condition, conclusion], index) =>
			row(index, condition, conclusion),
		);
		return NEIGHBOUR_SET.prompts.map(({ prompt, query, fact, hits }) => ({
			prompt,
			fact,
			found: ranked(query, facts, joined(query, facts, hits), kind),
		}));
	};

	it("gives no memory to a prompt about a file that no memory names", () => {
		const results = nextToFiles("automatic");
		expect(results.filter(({ fact }) => fact === null)).toHaveLength(31);
		expect(noisy(results)).toEqual([]);
	});

	it("keeps the fact of each related prompt next to facts about files", () => {
		const results = nextToFiles("automatic");
		expect(results.filter(({ fact }) => fact !== null)).toHaveLength(34);
		expect(kept(results)).toBe(34);
	});

	it("gives no memory to a deliberate query that is only another path", () => {
		const paths = NEIGHBOUR_SET.prompts
			.filter(({ query, fact }) => fact === null && !query.includes(" "))
			.map(({ prompt }) => prompt);
		expect(paths.length).toBeGreaterThanOrEqual(3);
		expect(
			noisy(nextToFiles("deliberate")).filter((prompt) =>
				paths.includes(prompt),
			),
		).toEqual([]);
	});

	it("loses few related prompts when the search by meaning is late", () => {
		expect(kept(recalls(LITERAL_SET, false))).toBeGreaterThanOrEqual(12);
		expect(kept(recalls(SEMANTIC_SET, false))).toBeGreaterThanOrEqual(9);
	});
});

describe("semantic hits and file names", () => {
	/** Whether `query` keeps a semantic hit of `score` on the fact of both texts. */
	const hit = (
		query: string,
		condition: string,
		conclusion = "Do it.",
		score = 0.6,
	) =>
		joined(query, [row(1, condition, conclusion)], [[0, score]]).length === 1;

	it("refuses a hit about another file", () => {
		const about = "When tools/evening/stickers.ts stops";
		expect(hit("tools/evening/boxes.ts", about)).toBe(false);
		expect(hit("tools/weekend/boxes.ts", about)).toBe(false);
		expect(hit("boxes.ts", about)).toBe(false);
		expect(hit("./tools/evening/boxes.ts", `${about}.`)).toBe(false);
	});

	it("refuses a hit whose conclusion names only a file of the same folder", () => {
		const use = "Use formatMoney from src/lib/money.ts.";
		expect(hit("src/lib/dates.ts", "When a total shows", use, 0.9)).toBe(false);
	});

	it("needs a higher score when the conclusion names a file of another folder", () => {
		const use = "Use formatMoney from src/lib/money.ts.";
		const page = "src/pages/cart.tsx total";
		expect(hit(page, "When a total shows", use, 0.57)).toBe(true);
		expect(hit(page, "When a total shows", use, 0.56)).toBe(false);
		expect(hit(page, "When a total shows", "Use cents.", 0.5)).toBe(true);
		expect(hit("show the total", "When a total shows", use, 0.5)).toBe(true);
	});

	it("needs a higher score on a fact without a file when the query is only a path", () => {
		const fact = "When a script runs on a laptop";
		expect(hit("scripts/deploy/prod.sh", fact, undefined, 0.56)).toBe(false);
		expect(hit("scripts/deploy/prod.sh", fact, undefined, 0.57)).toBe(true);
		expect(hit("scripts/deploy/prod.sh laptop", fact, undefined, 0.5)).toBe(
			true,
		);
	});

	it("keeps a hit that names the file of the query, in a longer or shorter form", () => {
		expect(hit("db/seed.sql", "When seed.sql stops")).toBe(true);
		expect(hit("seed.sql", "When db/seed.sql stops")).toBe(true);
		expect(
			hit("a/x.ts b/y.ts", "When b/y.ts stops", "Do not edit a/z.ts."),
		).toBe(true);
	});

	it("keeps a hit without a file, and each hit of a query without a file", () => {
		const about = "When tools/evening/stickers.ts stops";
		expect(hit("src/import/orders.ts", "When a CSV has bad accents")).toBe(
			true,
		);
		expect(hit("etiquetas paradas", about)).toBe(true);
		expect(hit("Node.js update", about)).toBe(true);
		expect(hit("org/repo release", about)).toBe(true);
	});

	it("does not take a dotted name, a version or a URL for a file", () => {
		for (const name of [
			"process.env",
			"Node.js",
			"1.5/2.5",
			"https://example.com/a/page.html",
		])
			expect(hit("src/mail/send.ts", `When ${name} changes`), name).toBe(true);
	});

	it("finds a file name after the first 32 words of a fact", () => {
		const long = `When ${"a b c d ".repeat(10)} scripts/stickers.ts stops`;
		expect(hit("scripts/boxes.ts", long)).toBe(false);
	});

	it("keeps a fact about another file that matches by its words", () => {
		const facts = [row(1, "When src/jobs/mailer.ts sends an email twice", "")];
		const query = "src/jobs/bills.ts sends email";
		expect(
			ranked(query, facts, joined(query, facts, [[0, 0.7]]), "automatic"),
		).toEqual([id(1)]);
	});
});

describe("memoryRecallSnippet", () => {
	it("builds a snippet with the live ETag that the result schema accepts", () => {
		const snippet = memoryRecallSnippet(
			row(1, "When tests run", "Run them.", { rev: 4 }),
		);
		expect(snippet).toEqual({
			memory_id: id(1),
			scope: "project",
			scope_label: "github.com/Org/Repo",
			etag: formatETag(EPOCH, 4),
			condition: "When tests run",
			conclusion: "Run them.",
		});
		expect(
			MemoryRecallResultSchema.safeParse({
				epoch: EPOCH,
				snippets: [snippet],
				coverage: "complete",
				semantic_coverage: "disabled",
			}).success,
		).toBe(true);
	});
});

describe("decideMemoryRecallAdmission", () => {
	/** Clock of the tests, in Unix milliseconds. */
	const now = 1_000_000_000;
	/** Counts of a new session. */
	const fresh: MemoryRecallSessionCounts = {
		turn: 0,
		automatic: 0,
		deliberate: 0,
		work: 0,
		used: 0,
		since: now,
	};

	/** Decide one recall of turn 1 at `now`, with `overrides`. */
	function decide(
		overrides: Partial<Parameters<typeof decideMemoryRecallAdmission>[0]>,
	) {
		return decideMemoryRecallAdmission({
			kind: "deliberate",
			turn: 1,
			session: fresh,
			grantRecent: 0,
			turnLimits: true,
			now,
			...overrides,
		});
	}

	it("admits one automatic, two deliberate and two work recalls per turn", () => {
		const kinds = ["automatic", "work", "deliberate", "work", "deliberate"];
		let session = fresh;
		for (const kind of kinds as MemoryRecallKind[]) {
			const decision = decide({ kind, session });
			if (!decision.ok) throw new Error(`refused ${kind}`);
			session = decision.next;
		}
		expect(session).toEqual({
			turn: 1,
			automatic: 1,
			deliberate: 2,
			work: 2,
			used: 5,
			since: now,
		});
		for (const kind of ["automatic", "deliberate", "work"] as const)
			expect(decide({ kind, session }).ok).toBe(false);
	});

	it("resets the turn counts on a new turn and refuses an old turn", () => {
		const session = {
			turn: 2,
			automatic: 1,
			deliberate: 2,
			work: 2,
			used: 5,
			since: now,
		};
		expect(decide({ kind: "work", turn: 3, session })).toEqual({
			ok: true,
			next: {
				turn: 3,
				automatic: 0,
				deliberate: 0,
				work: 1,
				used: 6,
				since: now,
			},
		});
		expect(decide({ session }).ok).toBe(false);
	});

	it("refuses at 60 used places and at 60 per grant per minute", () => {
		const session = { ...fresh, used: 60 };
		expect(decide({ session }).ok).toBe(false);
		expect(decide({ session: { ...session, used: 59 } }).ok).toBe(true);
		expect(decide({ grantRecent: 60 }).ok).toBe(false);
	});

	it("gives one place back every 30 seconds and keeps the rest of the time", () => {
		const session = { ...fresh, used: 60 };
		expect(decide({ session, now: now + 29_999 }).ok).toBe(false);
		const next = decide({ session, now: now + 30_000 });
		expect(next).toMatchObject({ next: { used: 60, since: now + 30_000 } });
		// 25 seconds of the third period stay for the next place.
		expect(decide({ session, now: now + 85_000 })).toMatchObject({
			next: { used: 59, since: now + 60_000 },
		});
	});

	it("starts a full session again after a long wait", () => {
		// Not a full number of periods, so the time starts at `later` and not before it.
		const later = now + 10 * 60 * 60_000 + 10_000;
		expect(
			decide({ session: { ...fresh, used: 60 }, now: later }),
		).toMatchObject({ next: { used: 1, since: later } });
	});

	it("gives no place for a clock that goes back, and counts from the new time", () => {
		const session = { ...fresh, used: 10 };
		expect(decide({ session, now: now - 90_000 })).toMatchObject({
			next: { used: 11, since: now - 90_000 },
		});
	});

	it("applies no turn limit and gives no place back without turn limits", () => {
		const session = { ...fresh, deliberate: 5, used: 5 };
		const later = now + 60_000;
		expect(decide({ turn: 0, session, turnLimits: false, now: later })).toEqual(
			{
				ok: true,
				next: { ...fresh, deliberate: 6, used: 6, since: later },
			},
		);
		expect(
			decide({
				session: { ...session, used: 60 },
				turnLimits: false,
				now: later,
			}).ok,
		).toBe(false);
	});
});

describe("host recall count", () => {
	it("holds the automatic and the work recalls in one number", () => {
		for (const automatic of [0, 1])
			for (const work of [0, 1, 2])
				expect(unpackHostRecalls(packHostRecalls({ automatic, work }))).toEqual(
					{ automatic, work },
				);
		// The values of an older Worker keep their meaning.
		expect(unpackHostRecalls(0)).toEqual({ automatic: 0, work: 0 });
		expect(unpackHostRecalls(1)).toEqual({ automatic: 1, work: 0 });
	});
});

describe("rankMemoryRecall identifier boundaries", () => {
	it("does not match an identifier followed by a dotted continuation", () => {
		const rows = [
			row(1, "Task OAB-76.4 owns recall", "It is a subtask."),
			row(2, "The parent task is OAB-76.", "It ends the sentence."),
		];
		expect(ranked("OAB-76", rows)).toEqual([id(2)]);
	});

	it("matches a path or dotted identifier after `/` or `.`", () => {
		const rows = [
			row(1, "When apps/worker/src/memory.ts changes", "Run the tests."),
			row(2, "When env.MEMORY_ENABLED is unset", "Memory is off."),
			row(3, "When other-memory.ts changes", "Not the same file."),
		];
		expect(ranked("memory.ts", rows)).toEqual([id(1)]);
		expect(ranked("MEMORY_ENABLED", rows)).toEqual([id(2)]);
	});

	it("ranks a full-token identifier match above a suffix match", () => {
		const rows = [
			row(1, "When app.config.ts changes", "Rebuild the app."),
			row(2, "When config.ts changes", "Reload the config."),
		];
		expect(ranked("config.ts", rows)).toEqual([id(2), id(1)]);
	});

	it("keeps the right boundary strict", () => {
		const rows = [
			row(1, "See OAB-761 and OAB-76.4", "Neither is OAB 76."),
			row(2, "See src/memory.tsx", "Another file."),
		];
		expect(ranked("OAB-76", rows)).toEqual([]);
		expect(ranked("memory.ts", rows)).toEqual([]);
	});
});

describe("rankMemoryRecall content term folding", () => {
	it("counts accent variants of one content term once", () => {
		const rows = [
			row(1, "Cuando cambia la configuración", "Revisa todo."),
			row(2, "Cuando cambia el archivo", "Revisa el registro."),
		];
		// Row 1 matches one folded term, row 2 matches two. A double count of the accent
		// variants would tie them, and the lower memory ID would rank row 1 first.
		expect(
			ranked("configuracion configuración archivo registro", rows),
		).toEqual([id(2), id(1)]);
	});
});

/**
 * Fastest time of `whole` divided by the fastest time of `parts`, from eight rounds, the pattern
 * of `packages/protocol/test/memory-safety.test.ts`. One round runs both, so a load that comes or
 * goes in the middle does not hit only one of them.
 */
function fastestRatio(whole: () => unknown, parts: () => unknown): number {
	const rounds = Array.from({ length: 8 }, () => {
		const started = performance.now();
		whole();
		const between = performance.now();
		parts();
		return [between - started, performance.now() - between] as const;
	});
	return (
		Math.min(...rounds.map(([time]) => time)) /
		Math.min(...rounds.map(([, time]) => time))
	);
}

describe("rankMemoryRecall cost", () => {
	const body = "configuración sincronización ".repeat(18).slice(0, 500);
	const rows = Array.from({ length: 256 }, (_, n) => row(n + 1, body, body));
	const query = Array.from({ length: 32 }, (_, n) => `acción${n}é`).join(" ");
	const terms = memoryQueryTerms(query);

	// Each test gives the same rows, terms and text to both sides, so a linear cost gives a ratio
	// near 1 on any machine. A quadratic cost gives a ratio near the number of parts. The time
	// limit of a test only has to stop a hang.

	it("ranks 256 candidates with 32 accented terms in linear time", () => {
		expect(terms).toHaveLength(32);
		const parts = Array.from({ length: 32 }, (_, n) =>
			rows.slice(n * 8, n * 8 + 8),
		);
		expect(
			fastestRatio(
				() => rankMemoryRecall(terms, rows, [], "deliberate"),
				() => {
					for (const part of parts)
						rankMemoryRecall(terms, part, [], "deliberate");
				},
			),
		).toBeLessThan(6);
	}, 60_000);

	it("reads the text of a candidate in linear time", () => {
		const long = [row(1, body.repeat(256), body.repeat(256))];
		expect(
			fastestRatio(
				() => rankMemoryRecall(terms, long, [], "deliberate"),
				() => rankMemoryRecall(terms, rows, [], "deliberate"),
			),
		).toBeLessThan(8);
	}, 60_000);
});

describe("memoryRecallDeadline", () => {
	it("uses the smaller of 550 ms and the host budget less 100 ms", () => {
		expect(memoryRecallDeadline(undefined)).toBe(550);
		expect(memoryRecallDeadline(700)).toBe(550);
		expect(memoryRecallDeadline(600)).toBe(500);
		expect(memoryRecallDeadline(250)).toBe(150);
		expect(memoryRecallDeadline(50)).toBe(0);
	});
});

describe("joinMemorySemanticHits", () => {
	/** One hit of `n` in `epoch` at `rev` with `score`. */
	function hit(n: number, score: number, rev = 1, epoch = "e") {
		return {
			vectorId: `v${n}`,
			score,
			metadata: { memory_id: id(n), rev, epoch },
		};
	}

	const candidates = [
		{ ...row(1, "c", "c"), epoch: "e", rev: 1 },
		{ ...row(2, "c", "c"), epoch: "e", rev: 2 },
		{ ...row(3, "c", "c"), scope: "general" as const, epoch: "e", rev: 1 },
	];

	it("keeps hits of the live revision and epoch in their own scope, best score first", () => {
		expect(
			joinMemorySemanticHits([], candidates, {
				project: [hit(1, 0.7), hit(2, 0.9, 2)],
				general: [hit(3, 0.8)],
			}),
		).toEqual([id(2), id(3), id(1)]);
	});

	it("drops a stale revision, another epoch, another scope and a low score", () => {
		expect(
			joinMemorySemanticHits([], candidates, {
				project: [
					hit(2, 0.9, 1),
					hit(1, 0.9, 1, "old"),
					hit(3, 0.9),
					hit(1, 0.499),
				],
				general: [hit(1, 0.9)],
			}),
		).toEqual([]);
	});

	it("keeps a hit at the minimum score of 0.50", () => {
		expect(
			joinMemorySemanticHits([], candidates, {
				project: [hit(1, 0.5)],
				general: [hit(3, 0.508)],
			}),
		).toEqual([id(3), id(1)]);
	});

	it("keeps the first hit of a duplicate memory ID", () => {
		expect(
			joinMemorySemanticHits([], candidates, {
				project: [hit(1, 0.9), hit(1, 0.6)],
				general: null,
			}),
		).toEqual([id(1)]);
	});
});
