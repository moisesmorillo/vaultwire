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
	memoryRecallDeadline,
	memoryRecallSnippet,
	rankMemoryRecall,
} from "@worker/application/memory-recall";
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

/** Rank `candidates` for `query` and return the memory IDs in order. */
function ranked(
	query: string,
	candidates: MemoryRecallCandidate[],
	semantic: string[] = [],
): string[] {
	return rankMemoryRecall(memoryQueryTerms(query), candidates, semantic).map(
		(candidate) => candidate.memoryId,
	);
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
	const fresh = { turn: 0, automatic: 0, deliberate: 0, total: 0 };

	it("admits one automatic and two deliberate recalls per turn", () => {
		let counts = fresh;
		const kinds = ["automatic", "deliberate", "deliberate"] as const;
		for (const kind of kinds) {
			const decision = decideMemoryRecallAdmission({
				kind,
				turn: 1,
				session: counts,
				grantRecent: 0,
				turnLimits: true,
			});
			if (!decision.ok) throw new Error(`refused ${kind}`);
			counts = decision.next;
		}
		expect(counts).toEqual({ turn: 1, automatic: 1, deliberate: 2, total: 3 });
		for (const kind of ["automatic", "deliberate"] as const)
			expect(
				decideMemoryRecallAdmission({
					kind,
					turn: 1,
					session: counts,
					grantRecent: 0,
					turnLimits: true,
				}).ok,
			).toBe(false);
	});

	it("resets the turn counts on a new turn and refuses an old turn", () => {
		const session = { turn: 2, automatic: 1, deliberate: 2, total: 3 };
		const next = decideMemoryRecallAdmission({
			kind: "automatic",
			turn: 3,
			session,
			grantRecent: 0,
			turnLimits: true,
		});
		expect(next).toEqual({
			ok: true,
			next: { turn: 3, automatic: 1, deliberate: 0, total: 4 },
		});
		expect(
			decideMemoryRecallAdmission({
				kind: "deliberate",
				turn: 1,
				session,
				grantRecent: 0,
				turnLimits: true,
			}).ok,
		).toBe(false);
	});

	it("refuses at 60 per session and 60 per grant per minute", () => {
		expect(
			decideMemoryRecallAdmission({
				kind: "deliberate",
				turn: 9,
				session: { turn: 8, automatic: 0, deliberate: 0, total: 60 },
				grantRecent: 0,
				turnLimits: true,
			}).ok,
		).toBe(false);
		expect(
			decideMemoryRecallAdmission({
				kind: "deliberate",
				turn: 1,
				session: fresh,
				grantRecent: 60,
				turnLimits: true,
			}).ok,
		).toBe(false);
	});

	it("applies no turn limit without turn limits", () => {
		const session = { turn: 0, automatic: 0, deliberate: 5, total: 5 };
		expect(
			decideMemoryRecallAdmission({
				kind: "deliberate",
				turn: 0,
				session,
				grantRecent: 0,
				turnLimits: false,
			}),
		).toEqual({
			ok: true,
			next: { turn: 0, automatic: 0, deliberate: 6, total: 6 },
		});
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
 * Time `run` as the fastest of five calls after one warm-up call, the pattern of
 * `packages/protocol/test/memory-safety.test.ts`. The minimum drops scheduler noise.
 */
function fastestRunMs(run: () => unknown): number {
	run();
	const runs = Array.from({ length: 5 }, () => {
		const started = performance.now();
		run();
		return performance.now() - started;
	});
	return Math.min(...runs);
}

describe("rankMemoryRecall cost", () => {
	it("ranks 256 candidates of 1 KiB with 32 accented terms within the bound", () => {
		const body = "configuración sincronización ".repeat(18).slice(0, 500);
		const rows = Array.from({ length: 256 }, (_, n) => row(n + 1, body, body));
		const query = Array.from({ length: 32 }, (_, n) => `acción${n}é`).join(" ");
		const terms = memoryQueryTerms(query);
		expect(terms).toHaveLength(32);
		expect(fastestRunMs(() => rankMemoryRecall(terms, rows))).toBeLessThan(50);
	});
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
			joinMemorySemanticHits(candidates, {
				project: [hit(1, 0.7), hit(2, 0.9, 2)],
				general: [hit(3, 0.8)],
			}),
		).toEqual([id(2), id(3), id(1)]);
	});

	it("drops a stale revision, another epoch, another scope and a low score", () => {
		expect(
			joinMemorySemanticHits(candidates, {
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
			joinMemorySemanticHits(candidates, {
				project: [hit(1, 0.5)],
				general: [hit(3, 0.508)],
			}),
		).toEqual([id(3), id(1)]);
	});

	it("keeps the first hit of a duplicate memory ID", () => {
		expect(
			joinMemorySemanticHits(candidates, {
				project: [hit(1, 0.9), hit(1, 0.6)],
				general: null,
			}),
		).toEqual([id(1)]);
	});
});
