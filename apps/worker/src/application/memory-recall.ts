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
	MEMORY_RECALL_SESSION_REFILL_MS,
	MEMORY_RECALL_WORK_PER_TURN,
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

/**
 * A name of path characters, without a leading `./` or `/`. A name inside a URL does not match,
 * because the name there follows `/` or `.`.
 */
const PATH_NAME = /(?<![\w./:-])(?:\.{0,2}\/)*([\w.-]+(?:\/[\w.-]+)*)/g;

/** Last segment of a path that ends in an extension. */
const PATH_WITH_EXTENSION = /\/[\w.-]*\.[A-Za-z][A-Za-z0-9]{0,7}$/;

/**
 * A file name without a folder. Only common extensions count, because `process.env` has the same
 * shape. A name such as `Node.js` is a product.
 */
const BARE_FILE =
	/^(?![A-Z][a-z]+\.js$)[\w.-]+\.(?:[cm]?[jt]sx?|json|ya?ml|toml|md|sql|sh|py|go|rs|rb|java|kt|swift|css|html|csv|txt|vue|php|c|h|cpp|cs)$/;

/** File names in `text`, each with the folder that the text gives. */
function fileNames(text: string): string[] {
	return [...text.matchAll(PATH_NAME)]
		.map((match) => (match[1] ?? "").replace(/\.+$/, ""))
		.filter((name) => PATH_WITH_EXTENSION.test(name) || BARE_FILE.test(name));
}

/** Whether two names can be one file: they are equal, or one is the end of the other path. */
function isSameFile(a: string, b: string): boolean {
	return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/** Folder of a file name, or `null` for a name without one. */
function folderOf(file: string): string | null {
	const end = file.lastIndexOf("/");
	return end < 0 ? null : file.slice(0, end);
}

/**
 * Lowest score of a hit that the text of a path alone can explain: the conclusion names a file of
 * another folder, often a helper to use, or the query is only file names. In the synthetic bge-m3
 * measurement of 2026-12-16, unrelated prompts give at most 0.562 there, and the prompts that need
 * the helper give 0.582 or more.
 */
const PATH_QUERY_MIN_SCORE = 0.57;

/** The files that a query names, and whether it holds no other term. */
type QueryFiles = Readonly<{ names: readonly string[]; only: boolean }>;

/** Files of one query. A term of `terms` is a file name or it holds none. */
function queryFilesOf(terms: readonly MemoryQueryTerm[]): QueryFiles {
	const names = terms.flatMap((term) => fileNames(term.text));
	return { names, only: names.length === terms.length };
}

/**
 * Lowest score of a semantic hit on `candidate` for a query that names `asked`. An embedding puts
 * paths close together, so a query with a path gets a hit on each memory that names a neighbour
 * file (OAB-76.20).
 *
 * - {@link MEMORY_SEMANTIC_MIN_SCORE} without a file in the query, when both name the same file,
 *   or when the candidate names no file and the query has other terms.
 * - No score is enough when the condition names another file, because the memory applies to that
 *   file, or when the conclusion names another file in the folder of a query file.
 * - {@link PATH_QUERY_MIN_SCORE} in the other cases.
 */
function semanticMinScore(
	asked: QueryFiles,
	candidate: MemoryRecallCandidate,
): number {
	if (asked.names.length === 0) return MEMORY_SEMANTIC_MIN_SCORE;
	const condition = fileNames(candidate.condition);
	const conclusion = fileNames(candidate.conclusion);
	const named = [...condition, ...conclusion];
	if (named.length === 0)
		return asked.only ? PATH_QUERY_MIN_SCORE : MEMORY_SEMANTIC_MIN_SCORE;
	if (named.some((file) => asked.names.some((name) => isSameFile(file, name))))
		return MEMORY_SEMANTIC_MIN_SCORE;
	const folders = new Set(asked.names.map(folderOf));
	const isNeighbour =
		condition.length > 0 ||
		conclusion.some((file) => {
			const folder = folderOf(file);
			return folder !== null && folders.has(folder);
		});
	return isNeighbour ? Number.POSITIVE_INFINITY : PATH_QUERY_MIN_SCORE;
}

/** Order of two candidates by scope: project before general. */
function scopeOrder(a: MemoryRecallCandidate, b: MemoryRecallCandidate) {
	return (a.scope === "project" ? 0 : 1) - (b.scope === "project" ? 0 : 1);
}

/** Order of two memory IDs: the lower ID first. */
function idOrder(a: MemoryRecallCandidate, b: MemoryRecallCandidate) {
	return a.memoryId < b.memoryId ? -1 : a.memoryId > b.memoryId ? 1 : 0;
}

/**
 * Fewest distinct matched words that let a candidate without an identifier match and without a
 * semantic rank into the result of each kind of recall.
 *
 * - `automatic`: two. The host sends the words of any prompt, and one common word such as
 *   "partner" or "changes" matched a memory of another subject.
 * - `deliberate`: one, because the model chose the words.
 * - `work`: one. The terms are names of a failure, and some are one plain word here, such as the
 *   SQLSTATE code `42P01`. The host drops each memory that does not name the failure.
 */
const MIN_WORDS: Readonly<Record<MemoryRecallKind, number>> = {
	automatic: 2,
	deliberate: 1,
	work: 1,
};

/**
 * Rank the candidates of one recall and keep at most three.
 *
 * 1. Exact tier: candidates with at least one identifier match, by identifier match count
 *    (high first), then by whole-token matches (high first, so a full match ranks above a path
 *    or dotted suffix match), then project before general, then the lower memory ID.
 * 2. Fused tier: other candidates with a literal match or a semantic rank, by reciprocal rank
 *    fusion of the literal list and `semantic`, then the lower memory ID.
 *
 * The literal list holds candidates with an identifier match, with {@link MIN_WORDS} matched words
 * for `kind`, or with one matched word and a semantic rank. It orders by matched term count (high
 * first), then project before general, then the lower memory ID. A candidate outside this list and
 * outside `semantic` never returns. Duplicate memory IDs keep their first row.
 *
 * @param terms - Query terms from `memoryQueryTerms`.
 * @param candidates - Current rows of the authorized scopes only. The caller filters scope first.
 * @param semantic - Memory IDs in semantic rank order, already joined to `candidates`. An ID
 *   without a candidate row is ignored.
 * @param kind - Kind of the recall, for {@link MIN_WORDS}.
 */
export function rankMemoryRecall(
	terms: readonly MemoryQueryTerm[],
	candidates: readonly MemoryRecallCandidate[],
	semantic: readonly string[],
	kind: MemoryRecallKind,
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
	const semanticIds = new Set(semantic);
	const literal = all
		.filter(
			({ memoryId }) =>
				exactIds.has(memoryId) ||
				(scores.get(memoryId)?.words ?? 0) >=
					(semanticIds.has(memoryId) ? 1 : MIN_WORDS[kind]),
		)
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
 * Kind of one recall. `automatic`: the request has `budget_ms`, which a host sends only with its
 * recall before a prompt. `work`: the request has `kind: "work"`, for the recall of a host after a
 * failed command. `deliberate`: every other request.
 */
export type MemoryRecallKind = "automatic" | "deliberate" | "work";

/**
 * Recall counts of one grant and session: the latest turn, the recalls of each kind in that
 * turn, and the used places of the session. A new session reads as all zero.
 */
export type MemoryRecallSessionCounts = Readonly<{
	turn: number;
	automatic: number;
	deliberate: number;
	work: number;
	/** Used places, from 0 through {@link MEMORY_RECALL_SESSION_MAX}. */
	used: number;
	/** Unix milliseconds from which the time for the next returned place runs. */
	since: number;
}>;

/** Admission decision: the counts to store, or a refusal (`429 capped`). */
export type MemoryRecallAdmission =
	| { ok: true; next: MemoryRecallSessionCounts }
	| { ok: false };

/** Most recalls of each kind in one host turn. */
const PER_TURN: Readonly<Record<MemoryRecallKind, number>> = {
	automatic: MEMORY_RECALL_AUTOMATIC_PER_TURN,
	deliberate: MEMORY_RECALL_DELIBERATE_PER_TURN,
	work: MEMORY_RECALL_WORK_PER_TURN,
};

/** Counts of the two recall kinds that a host starts without the model. */
type HostRecalls = Readonly<{ automatic: number; work: number }>;

/**
 * Pack the host recalls of a turn into the one stored number `turn_automatic`: the automatic
 * recall adds 1 and each work recall adds 2. So the work count needs no new column, and a Worker
 * without work recalls reads its own values unchanged. Such a Worker reads a packed value above 0
 * as "the automatic recall of this turn is used". `automatic` is 0 or 1.
 */
export function packHostRecalls(counts: HostRecalls): number {
	return counts.automatic + 2 * counts.work;
}

/** Read the number of {@link packHostRecalls}. */
export function unpackHostRecalls(packed: number): HostRecalls {
	return { automatic: packed % 2, work: Math.floor(packed / 2) };
}

/**
 * Used places of a session at `now`, after the places that came back. One place comes back for
 * each full {@link MEMORY_RECALL_SESSION_REFILL_MS} since `since`, and the rest of the time counts
 * for the next place. With no place in use, or after a clock that went back, the time starts at
 * `now`.
 */
function refill(
	session: MemoryRecallSessionCounts,
	now: number,
): { used: number; since: number } {
	const periods = Math.max(
		0,
		Math.floor((now - session.since) / MEMORY_RECALL_SESSION_REFILL_MS),
	);
	const used = Math.max(0, session.used - periods);
	return used === 0 || now < session.since
		? { used, since: now }
		: {
				used,
				since: session.since + periods * MEMORY_RECALL_SESSION_REFILL_MS,
			};
}

/**
 * Decide the admission of one recall. Refuses when:
 * - the session has {@link MEMORY_RECALL_SESSION_MAX} used places at `now`;
 * - the grant made {@link MEMORY_RECALL_GRANT_PER_MINUTE} recalls in the last 60 seconds;
 * - with turn limits, `turn` is lower than the stored turn (an old turn gets no new allowance);
 * - with turn limits, the turn holds one automatic, two deliberate or two work recalls already.
 *
 * Each kind has its own count, and a new turn starts the counts at zero. Without turn limits (the
 * memory MCP endpoint), only the session and grant limits apply, and the stored turn does not
 * change. No place comes back there, because the endpoint starts a new session each UTC hour.
 * `input.grantRecent` counts the recalls of the grant in the last 60 seconds, across sessions.
 * `input.now` is in Unix milliseconds.
 */
export function decideMemoryRecallAdmission(input: {
	kind: MemoryRecallKind;
	turn: number;
	session: MemoryRecallSessionCounts;
	grantRecent: number;
	turnLimits: boolean;
	now: number;
}): MemoryRecallAdmission {
	const { session, kind } = input;
	const places = input.turnLimits
		? refill(session, input.now)
		: { used: session.used, since: input.now };
	if (places.used >= MEMORY_RECALL_SESSION_MAX) return { ok: false };
	if (input.grantRecent >= MEMORY_RECALL_GRANT_PER_MINUTE) return { ok: false };
	if (input.turnLimits && input.turn < session.turn) return { ok: false };
	const sameTurn = !input.turnLimits || input.turn === session.turn;
	const counts = {
		automatic: sameTurn ? session.automatic : 0,
		deliberate: sameTurn ? session.deliberate : 0,
		work: sameTurn ? session.work : 0,
	};
	if (input.turnLimits && counts[kind] >= PER_TURN[kind]) return { ok: false };
	return {
		ok: true,
		next: {
			turn: input.turnLimits ? input.turn : session.turn,
			...counts,
			[kind]: counts[kind] + 1,
			used: places.used + 1,
			since: places.since,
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
 * score is at least {@link semanticMinScore} of the candidate. So a stale, deleted, superseded or
 * foreign vector never returns, and a memory about a neighbour of a file in `terms` returns only
 * by its matched words. A repeated memory ID keeps its best hit.
 */
export function joinMemorySemanticHits(
	terms: readonly MemoryQueryTerm[],
	candidates: readonly MemoryRecallCandidate[],
	hits: MemoryNamespaceHits,
): string[] {
	const live = new Map(
		candidates.map((candidate) => [
			`${candidate.scope}:${candidate.memoryId}`,
			candidate,
		]),
	);
	const asked = queryFilesOf(terms);
	const joined = (["project", "general"] as const).flatMap((scope) =>
		(hits[scope] ?? []).filter((hit) => {
			const candidate = live.get(`${scope}:${hit.metadata.memory_id}`);
			return (
				candidate !== undefined &&
				hit.metadata.epoch === candidate.epoch &&
				hit.metadata.rev === candidate.rev &&
				hit.score >= semanticMinScore(asked, candidate)
			);
		}),
	);
	const ordered = joined.sort((a, b) => b.score - a.score);
	return [...new Set(ordered.map((hit) => hit.metadata.memory_id))];
}
