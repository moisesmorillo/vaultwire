/**
 * Recall ranking and recall admission (agent-memory spec, "Recall when needed" and "Resource and
 * release gates"). Pure functions: storage reads the candidate rows of the authorized scopes and
 * the counters, and these functions decide. The full ranking contract is in
 * `docs/api/memory-recall.md`.
 * @packageDocumentation
 */

import {
	formatETag,
	MEMORY_RECALL_AUTOMATIC_PER_TURN,
	MEMORY_RECALL_DELIBERATE_PER_TURN,
	MEMORY_RECALL_GRANT_PER_MINUTE,
	MEMORY_RECALL_MAX_SNIPPETS,
	MEMORY_RECALL_SESSION_MAX,
	type MemoryQueryTerm,
	type MemorySnippet,
} from "@vaultwire/protocol";
import {
	MEMORY_SEMANTIC_MIN_SCORE,
	type MemoryVectorHit,
} from "@worker/application/memory-semantic";

/** Constant `k` of reciprocal rank fusion: a row at rank `r` of one list adds `1 / (k + r)`. */
export const MEMORY_RRF_K = 60;

/**
 * One current registry row of an authorized scope, ready for ranking. Storage reads it in the
 * same snapshot as the epoch, so `epoch` and `rev` form the live ETag.
 */
export type MemoryRecallCandidate = Readonly<{
	/** Memory record ID. */
	memoryId: string;
	/** `project` for the bound project, `general` for general memory. */
	scope: "project" | "general";
	/** Display folder of the project, or `general`. */
	scopeLabel: string;
	/** Vault epoch of the registry row. */
	epoch: string;
	/** Live revision of the note. */
	rev: number;
	/** Condition text of the note. */
	condition: string;
	/** Conclusion (learning) text of the note. */
	conclusion: string;
}>;

/**
 * Characters that continue an identifier token on its right side. A `.` continues it only before
 * such a character, so `OAB-76.4` continues `OAB-76`, and `OAB-76.` at a sentence end does not.
 */
const TOKEN_CHAR = "\\p{L}\\p{N}_$/\\-";

/**
 * Characters that continue an identifier token on its left side. `/` and `.` are not among them,
 * so `memory.ts` matches `apps/worker/src/memory.ts` and `MEMORY_ENABLED` matches
 * `env.MEMORY_ENABLED`.
 */
const LEFT_TOKEN_CHAR = "\\p{L}\\p{N}_$\\-";

/** Escape `text` for use outside a character class of a `u`-flag regular expression. */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Fold `text` for content-word matching: NFD, remove combining marks, lower case. So
 * `Configuración` and `configuracion` fold to the same text.
 */
export function foldMemoryText(text: string): string {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** One candidate text in both forms that the matchers read: raw and folded. */
type CandidateText = Readonly<{ raw: string; folded: string }>;

/**
 * One compiled query term: an exact identifier or a folded content word. `full` tells whether
 * an identifier also matches as a whole token with a strict left side, not only as a path or
 * dotted suffix. It is `false` for a content word.
 */
type TermMatcher = Readonly<{
	identifier: boolean;
	matches: (text: CandidateText) => boolean;
	full: (text: CandidateText) => boolean;
}>;

/**
 * Compile the matchers of one query. An identifier matches the raw text case-sensitively as a
 * whole token. On its left the character is not a letter, digit, `_`, `$` or `-`. On its right
 * it is none of these, nor `/`, nor a `.` before such a character. So `OAB-76` matches neither
 * `OAB-761` nor `OAB-76.4`. Another term matches the folded text as a whole word. Content terms
 * with the same folded form compile once, so `configuracion configuración` counts once.
 */
function termMatchers(terms: readonly MemoryQueryTerm[]): TermMatcher[] {
	const matchers: TermMatcher[] = [];
	const folded = new Set<string>();
	for (const term of terms) {
		if (term.identifier) {
			const right = `(?![${TOKEN_CHAR}]|\\.[${TOKEN_CHAR}])`;
			const escaped = escapeRegExp(term.text);
			const pattern = new RegExp(
				`(?<![${LEFT_TOKEN_CHAR}])${escaped}${right}`,
				"u",
			);
			const fullPattern = new RegExp(
				`(?<![${TOKEN_CHAR}.])${escaped}${right}`,
				"u",
			);
			matchers.push({
				identifier: true,
				matches: (text) => pattern.test(text.raw),
				full: (text) => fullPattern.test(text.raw),
			});
			continue;
		}
		const key = foldMemoryText(term.text);
		if (folded.has(key)) continue;
		folded.add(key);
		const pattern = new RegExp(
			`(?<![\\p{L}\\p{N}])${escapeRegExp(key)}(?![\\p{L}\\p{N}])`,
			"u",
		);
		matchers.push({
			identifier: false,
			matches: (text) => pattern.test(text.folded),
			full: () => false,
		});
	}
	return matchers;
}

/**
 * Literal match counts of one candidate. `full` counts the identifier matches that are whole
 * tokens, not only path or dotted suffixes.
 */
type LiteralScore = { identifiers: number; full: number; words: number };

/** Order of two candidates by scope: project before general. */
function scopeOrder(a: MemoryRecallCandidate, b: MemoryRecallCandidate) {
	return (a.scope === "project" ? 0 : 1) - (b.scope === "project" ? 0 : 1);
}

/** Order of two memory IDs: the lower ID first. */
function idOrder(a: MemoryRecallCandidate, b: MemoryRecallCandidate) {
	return a.memoryId < b.memoryId ? -1 : a.memoryId > b.memoryId ? 1 : 0;
}

/**
 * Rank the candidates of one recall and keep at most three.
 *
 * 1. Exact tier: candidates with at least one identifier match, by identifier match count
 *    (high first), then by whole-token matches (high first, so a full match ranks above a path
 *    or dotted suffix match), then project before general, then the lower memory ID.
 * 2. Fused tier: other candidates with a literal match or a semantic rank, by reciprocal rank
 *    fusion of the literal list and `semantic`, then the lower memory ID.
 *
 * The literal list holds candidates with at least one matched term, by matched term count (high
 * first), then project before general, then the lower memory ID. A candidate without a literal
 * match and outside `semantic` never returns. Duplicate memory IDs keep their first row.
 *
 * @param terms - Query terms from `memoryQueryTerms`.
 * @param candidates - Current rows of the authorized scopes only. The caller filters scope first.
 * @param semantic - Memory IDs in semantic rank order, already joined to `candidates`. An ID
 *   without a candidate row is ignored.
 */
export function rankMemoryRecall(
	terms: readonly MemoryQueryTerm[],
	candidates: readonly MemoryRecallCandidate[],
	semantic: readonly string[] = [],
): MemoryRecallCandidate[] {
	const matchers = termMatchers(terms);
	const unique = new Map<string, MemoryRecallCandidate>();
	for (const candidate of candidates)
		if (!unique.has(candidate.memoryId))
			unique.set(candidate.memoryId, candidate);
	const scores = new Map<string, LiteralScore>();
	for (const candidate of unique.values()) {
		const raw = `${candidate.condition}\n${candidate.conclusion}`;
		const text = { raw, folded: foldMemoryText(raw) };
		const score = { identifiers: 0, full: 0, words: 0 };
		for (const matcher of matchers) {
			if (!matcher.matches(text)) continue;
			if (!matcher.identifier) score.words++;
			else {
				score.identifiers++;
				if (matcher.full(text)) score.full++;
			}
		}
		scores.set(candidate.memoryId, score);
	}
	/** Literal match count of one candidate. */
	const matched = (candidate: MemoryRecallCandidate) => {
		const score = scores.get(candidate.memoryId);
		return score ? score.identifiers + score.words : 0;
	};
	const all = [...unique.values()];
	const exact = all
		.filter(
			(candidate) => (scores.get(candidate.memoryId)?.identifiers ?? 0) > 0,
		)
		.sort(
			(a, b) =>
				(scores.get(b.memoryId)?.identifiers ?? 0) -
					(scores.get(a.memoryId)?.identifiers ?? 0) ||
				(scores.get(b.memoryId)?.full ?? 0) -
					(scores.get(a.memoryId)?.full ?? 0) ||
				scopeOrder(a, b) ||
				idOrder(a, b),
		);
	const exactIds = new Set(exact.map((candidate) => candidate.memoryId));
	const literal = all
		.filter((candidate) => matched(candidate) > 0)
		.sort(
			(a, b) => matched(b) - matched(a) || scopeOrder(a, b) || idOrder(a, b),
		);
	const fused = new Map<string, number>();
	for (const list of [literal.map((c) => c.memoryId), semantic])
		list
			.filter((memoryId) => unique.has(memoryId))
			.forEach((memoryId, index) => {
				fused.set(
					memoryId,
					(fused.get(memoryId) ?? 0) + 1 / (MEMORY_RRF_K + index + 1),
				);
			});
	const rest = [...fused.keys()]
		.filter((memoryId) => !exactIds.has(memoryId))
		.map((memoryId) => unique.get(memoryId) as MemoryRecallCandidate)
		.sort(
			(a, b) =>
				(fused.get(b.memoryId) ?? 0) - (fused.get(a.memoryId) ?? 0) ||
				idOrder(a, b),
		);
	return [...exact, ...rest].slice(0, MEMORY_RECALL_MAX_SNIPPETS);
}

/** The wire snippet of one ranked candidate, with its live ETag. */
export function memoryRecallSnippet(
	candidate: MemoryRecallCandidate,
): MemorySnippet {
	return {
		memory_id: candidate.memoryId,
		scope: candidate.scope,
		scope_label: candidate.scopeLabel,
		etag: formatETag(candidate.epoch, candidate.rev),
		condition: candidate.condition,
		conclusion: candidate.conclusion,
	};
}

/**
 * Kind of one recall. A host sends `budget_ms` only with its automatic recall, so a request
 * with `budget_ms` is `automatic` and one without it is `deliberate`.
 */
export type MemoryRecallKind = "automatic" | "deliberate";

/**
 * Recall counts of one grant and session: the latest turn, the recalls of each kind in that
 * turn, and the recalls of the session in total. A new session reads as all zero.
 */
export type MemoryRecallSessionCounts = Readonly<{
	turn: number;
	automatic: number;
	deliberate: number;
	total: number;
}>;

/** Admission decision: the counts to store, or a refusal (`429 capped`). */
export type MemoryRecallAdmission =
	| { ok: true; next: MemoryRecallSessionCounts }
	| { ok: false };

/**
 * Decide the admission of one recall. Refuses when:
 * - the session holds {@link MEMORY_RECALL_SESSION_MAX} recalls;
 * - the grant made {@link MEMORY_RECALL_GRANT_PER_MINUTE} recalls in the last 60 seconds;
 * - with turn limits, `turn` is lower than the stored turn (an old turn gets no new allowance);
 * - with turn limits, the turn holds one automatic or two deliberate recalls already.
 *
 * A new turn starts its kind counts at zero. Without turn limits (the memory MCP endpoint),
 * only the session and grant limits apply, and the stored turn does not change.
 * `input.grantRecent` counts the recalls of the grant in the last 60 seconds, across sessions.
 */
export function decideMemoryRecallAdmission(input: {
	kind: MemoryRecallKind;
	turn: number;
	session: MemoryRecallSessionCounts;
	grantRecent: number;
	turnLimits: boolean;
}): MemoryRecallAdmission {
	const { session } = input;
	if (session.total >= MEMORY_RECALL_SESSION_MAX) return { ok: false };
	if (input.grantRecent >= MEMORY_RECALL_GRANT_PER_MINUTE) return { ok: false };
	const sameTurn = !input.turnLimits || input.turn === session.turn;
	if (input.turnLimits && input.turn < session.turn) return { ok: false };
	const automatic = sameTurn ? session.automatic : 0;
	const deliberate = sameTurn ? session.deliberate : 0;
	if (input.turnLimits) {
		if (
			input.kind === "automatic" &&
			automatic >= MEMORY_RECALL_AUTOMATIC_PER_TURN
		)
			return { ok: false };
		if (
			input.kind === "deliberate" &&
			deliberate >= MEMORY_RECALL_DELIBERATE_PER_TURN
		)
			return { ok: false };
	}
	return {
		ok: true,
		next: {
			turn: input.turnLimits ? input.turn : session.turn,
			automatic: automatic + (input.kind === "automatic" ? 1 : 0),
			deliberate: deliberate + (input.kind === "deliberate" ? 1 : 0),
			total: session.total + 1,
		},
	};
}

/** Server deadline of a recall without a host budget, in milliseconds. */
const MEMORY_RECALL_DEADLINE_MS = 550;

/** Time in milliseconds that the server keeps back from the host budget for the return. */
const MEMORY_RECALL_RETURN_MS = 100;

/** Shortest deadline in milliseconds that still starts the semantic path. */
export const MEMORY_SEMANTIC_MIN_DEADLINE_MS = 150;

/**
 * Server deadline of one recall in milliseconds, measured from Vault receipt: the smaller of
 * 550 and the host budget less 100, never below zero. A recall without `budget_ms` (deliberate
 * or MCP) gets 550. Below {@link MEMORY_SEMANTIC_MIN_DEADLINE_MS} the recall is literal-only.
 */
export function memoryRecallDeadline(budgetMs: number | undefined): number {
	if (budgetMs === undefined) return MEMORY_RECALL_DEADLINE_MS;
	return Math.max(
		0,
		Math.min(MEMORY_RECALL_DEADLINE_MS, budgetMs - MEMORY_RECALL_RETURN_MS),
	);
}

/**
 * Query hits of the two namespaces. `null` means the query failed or missed the deadline, so
 * the namespace contributes nothing.
 */
export type MemoryNamespaceHits = Readonly<{
	project: readonly MemoryVectorHit[] | null;
	general: readonly MemoryVectorHit[] | null;
}>;

/**
 * Join semantic hits to the current registry candidates and return memory IDs in semantic rank
 * order (best score first). A hit stays only when a candidate of the same scope has its memory
 * ID, and the hit's epoch and revision equal the candidate's live epoch and revision, and the
 * score is at least {@link MEMORY_SEMANTIC_MIN_SCORE}. So a stale, deleted, superseded or
 * foreign vector never returns. A repeated memory ID keeps its best hit.
 */
export function joinMemorySemanticHits(
	candidates: readonly MemoryRecallCandidate[],
	hits: MemoryNamespaceHits,
): string[] {
	const live = new Map(
		candidates.map((candidate) => [
			`${candidate.scope}:${candidate.memoryId}`,
			candidate,
		]),
	);
	const joined = (["project", "general"] as const).flatMap((scope) =>
		(hits[scope] ?? []).filter((hit) => {
			const candidate = live.get(`${scope}:${hit.metadata.memory_id}`);
			return (
				candidate !== undefined &&
				hit.score >= MEMORY_SEMANTIC_MIN_SCORE &&
				hit.metadata.epoch === candidate.epoch &&
				hit.metadata.rev === candidate.rev
			);
		}),
	);
	const ordered = joined.sort((a, b) => b.score - a.score);
	return [...new Set(ordered.map((hit) => hit.metadata.memory_id))];
}
