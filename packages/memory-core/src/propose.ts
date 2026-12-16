/**
 * The local staging-only tool `memory_propose` and the test evidence observer (agent-memory
 * spec, "Candidate channel and schema"). Staging holds no credential, sends nothing, and never
 * reports "saved". The checks run in a fixed order, and the first failure decides the reason.
 * @packageDocumentation
 */

import { activeBinding } from "@memory-core/binding";
import {
	classifyTestRun,
	type TestRun,
	type TestRunRefusal,
} from "@memory-core/commands";
import { randomHexId, uuidV7 } from "@memory-core/ids";
import {
	aboutOneRequest,
	asksToRemember,
	onlyAsksForWork,
	recalledNameIn,
	statesRule,
} from "@memory-core/proposal-noise";
import { commitExists, hasChanges } from "@memory-core/repository";
import type { MemoryRuntime } from "@memory-core/runtime";
import {
	currentSession,
	MAX_OBSERVED_TESTS,
	type SessionContext,
	type SessionState,
	textFingerprint,
	updateSession,
} from "@memory-core/session";
import {
	MAX_STAGED_PER_SESSION,
	type StagedEntry,
	stageEntry,
} from "@memory-core/staging";
import {
	findMemoryTextHazard,
	MEMORY_CANDIDATE_SCHEMA_VERSION,
	MEMORY_RECALLED_IDS_MAX,
	type MemoryCandidate,
	MemoryCandidateSchema,
} from "@vaultwire/protocol";
import type { z } from "zod";

/**
 * Why `memory_propose` refused a candidate. Each reason is safe to show to the model, because
 * no reason carries candidate text.
 */
export type ProposeRefusal =
	| "invalid_candidate"
	| "unsafe_text"
	| "memory_unavailable"
	| "no_turn"
	| "recalled_ids_unknown"
	| "injected_fact"
	| "recalled_only_evidence"
	| "one_request_only"
	| "request_is_no_evidence"
	| "already_in_memory"
	| "evidence_unattested"
	| "staging_full"
	| "staging_failed";

/** Result of `memory_propose`: a local staging ID, or a refusal. */
export type ProposeResult =
	| { status: "staged"; staging_id: string }
	| {
			status: "rejected";
			reason: ProposeRefusal;
			/** What the model must do now. It holds no text of the candidate. */
			message?: string;
			/** Field that failed the safety check, for `unsafe_text`. */
			field?: string;
			/** Schema issue paths and codes, for `invalid_candidate`. Never input values. */
			issues?: string[];
	  };

/**
 * Text for a refusal after which the model must not try again. `why` is one sentence. With
 * `replaces`, the text also says that the old memory stays, so the model does not report a change.
 */
function nothingToSave(why: string, replaces?: string): string {
	const stays = replaces === undefined ? "" : " The old memory stays as it is.";
	return `${why}${stays} Do not call memory_propose again for it.`;
}

/** Refusal of a candidate that no later session needs. */
type NoiseRefusal = Extract<ProposeResult, { status: "rejected" }>;

/**
 * Refuse a candidate that no later session needs, or return `undefined`:
 * - The condition or the learning speaks about one request ({@link aboutOneRequest}), and no user
 *   statement holds a rule ({@link statesRule}).
 * - The evidence only asks for work ({@link onlyAsksForWork}), and the checkout has no change. A
 *   changed file can be a fix that no test shows. A candidate with `replaces` gets this refusal also
 *   with a changed checkout, because a wrong correction removes a memory. It needs a rule or a fact
 *   that the user stated, a test or a commit.
 * - A memory that this turn recalled holds the same specific name ({@link recalledNameIn}). A candidate with
 *   `replaces` corrects that memory, and a user statement can bring a new fact, so both pass.
 *
 * A candidate that the user asked to remember ({@link asksToRemember}) always passes.
 */
async function noiseRefusal(
	candidate: MemoryCandidate,
	state: SessionState,
	cwd: string,
): Promise<NoiseRefusal | undefined> {
	if (asksToRemember(candidate.evidence)) return undefined;
	const text = `${candidate.condition}\n${candidate.learning}`;
	if (!statesRule(candidate.evidence) && aboutOneRequest(text))
		return {
			status: "rejected",
			reason: "one_request_only",
			message: nothingToSave(
				"This is about one request or one run, so no later task needs it.",
				candidate.replaces,
			),
		};
	if (
		onlyAsksForWork(candidate.evidence) &&
		(candidate.replaces !== undefined || !(await hasChanges(cwd)))
	)
		return {
			status: "rejected",
			reason: "request_is_no_evidence",
			message: nothingToSave(
				"The user asked for work and stated no rule, so there is nothing to save.",
				candidate.replaces,
			),
		};
	if (
		candidate.replaces !== undefined ||
		candidate.evidence.some((item) => item.type === "user_statement")
	)
		return undefined;
	const known = recalledNameIn(text, state.recalled);
	return known === undefined
		? undefined
		: {
				status: "rejected",
				reason: "already_in_memory",
				message: nothingToSave(
					`Memory ${known} already covers this, and only a correction with that ID in replaces can change it.`,
				),
			};
}

/** Lower-case text with collapsed white space, for equality checks against recalled text. */
function comparable(text: string): string {
	return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Each text field of a candidate with its path, for the safety check. */
function textFields(candidate: MemoryCandidate): Array<[string, string]> {
	const fields: Array<[string, string]> = [
		["condition", candidate.condition],
		["learning", candidate.learning],
		["source", candidate.source],
	];
	candidate.evidence.forEach((item, index) => {
		if (item.type === "test")
			fields.push([`evidence.${index}.command`, item.command]);
		fields.push([`evidence.${index}.observation`, item.observation]);
	});
	return fields;
}

/**
 * Whether every evidence observation only repeats recalled text. Equal text, or text that a
 * recalled condition or learning contains, counts as a repeat.
 */
function onlyRecalledEvidence(
	candidate: MemoryCandidate,
	state: SessionState,
): boolean {
	const recalled = state.recalled.flatMap((snippet) => [
		comparable(snippet.condition),
		comparable(snippet.conclusion),
	]);
	if (recalled.length === 0) return false;
	return candidate.evidence.every((item) => {
		const observation = comparable(item.observation);
		return recalled.some(
			(text) => text === observation || text.includes(observation),
		);
	});
}

/**
 * Check each evidence item against what the adapter observed: a test command with the same
 * outcome in this session, a commit object in the bound repository, or the current user turn.
 * Returns the attestation, or `null` when one item has no observation.
 */
async function attest(
	candidate: MemoryCandidate,
	state: SessionState,
	cwd: string,
): Promise<StagedEntry["attestation"] | null> {
	const turn = state.turn?.id;
	if (turn === undefined) return null;
	const attestation: StagedEntry["attestation"] = [];
	for (const item of candidate.evidence) {
		if (item.type === "test") {
			const seen = state.tests.find(
				(test) =>
					test.command === item.command && test.outcome === item.outcome,
			);
			if (!seen) return null;
			attestation.push({ type: "test", observed_turn: seen.turn ?? turn });
		} else if (item.type === "commit") {
			if (!(await commitExists(cwd, item.sha))) return null;
			attestation.push({ type: "commit", observed_turn: turn });
		} else attestation.push({ type: "user_statement", observed_turn: turn });
	}
	return attestation;
}

/** Help for `evidence_unattested`. One wrong item refuses the candidate, so it names the repair. */
const UNATTESTED =
	"The adapter did not see one of these items. Keep only a test command that ran alone with that exact outcome, or a commit of this repository, and call one more time.";

/** Fields of the flat evidence object of the tool that each evidence type does not use. */
const UNUSED_EVIDENCE_FIELDS: ReadonlyMap<unknown, readonly string[]> = new Map(
	[
		["user_statement", ["command", "outcome", "sha"]],
		["test", ["sha"]],
		["commit", ["command", "outcome"]],
	],
);

/**
 * Evidence item `item` without the fields that belong to another evidence type. The tool shows
 * one flat object for all types, so a model can fill each field. An unknown field stays, and the
 * schema then rejects it.
 */
function ownEvidenceFields(item: unknown): unknown {
	if (typeof item !== "object" || item === null) return item;
	const unused =
		UNUSED_EVIDENCE_FIELDS.get((item as { type?: unknown }).type) ?? [];
	return Object.fromEntries(
		Object.entries(item).filter(([key]) => !unused.includes(key)),
	);
}

/**
 * Schema issues as paths and codes. An unknown key is part of the path when it looks like a field
 * name. No input value is in the result.
 */
function issueList(error: z.ZodError): string[] {
	return error.issues.flatMap((issue) => {
		const keys =
			issue.code === "unrecognized_keys"
				? issue.keys.map((key) => (/^\w{1,40}$/.test(key) ? [key] : []))
				: [[]];
		return keys.map(
			(key) => `${[...issue.path, ...key].join(".")}: ${issue.code}`,
		);
	});
}

/**
 * Tool input with the two candidate fields that the tool does not ask for: the schema version,
 * and the recalled IDs, which are the ID in `replaces` or none. A value of the model stays, so
 * a call in the older form still works and gets the same checks. An empty `replaces` counts as
 * absent, and an evidence item keeps only its own fields ({@link ownEvidenceFields}).
 */
function withAdapterFields(input: unknown): unknown {
	if (typeof input !== "object" || input === null || Array.isArray(input))
		return input;
	const { replaces, evidence, ...rest } = input as Record<string, unknown>;
	const replaced = replaces === undefined || replaces === "" ? [] : [replaces];
	return {
		schema_version: MEMORY_CANDIDATE_SCHEMA_VERSION,
		recalled_ids: replaced,
		...rest,
		...(replaced.length > 0 ? { replaces } : {}),
		evidence: Array.isArray(evidence)
			? evidence.map(ownEvidenceFields)
			: evidence,
	};
}

/**
 * Recalled IDs of the turn for one capture, in recall order. A Worker accepts at most
 * {@link MEMORY_RECALLED_IDS_MAX}, and a turn can recall more. Then the ID `replaced` and the newest
 * ones stay. The local check against injected facts still covers every recalled text.
 */
function wireRecalledIds(
	state: SessionState,
	replaced: string | undefined,
): string[] {
	const ids = state.recalled.map((snippet) => snippet.memory_id);
	const others = ids.filter((id) => id !== replaced);
	const room = MEMORY_RECALLED_IDS_MAX - (ids.length - others.length);
	const kept = new Set(others.slice(-room));
	return ids.filter((id) => id === replaced || kept.has(id));
}

/**
 * Validate one model-supplied candidate and stage it for the turn-end flush.
 *
 * Check order:
 * 1. The candidate schema, after {@link withAdapterFields}.
 * 2. Secret, credential and instruction shapes in every text field.
 * 3. A bound repository and a current turn of this session.
 * 4. `recalled_ids` that this turn recalled. A foreign ID fails.
 * 5. A `learning` that is not the condition or conclusion of a snippet that this session
 *    recalled in any turn. The session keeps a fingerprint of each text for this check only.
 * 6. Evidence that is not only recalled text.
 * 7. A candidate that no later session needs ({@link noiseRefusal}).
 * 8. Adapter attestation of each evidence item.
 * 9. The limit of 32 candidates for each session. Every candidate that the session ever
 *    staged counts, also one that a flush already sent. The count and the entry change in
 *    one locked write, so a failed write uses no slot and gives `staging_failed`.
 *
 * The staged entry gets a UUIDv7 operation key and its preconditions before any send. Its
 * `recalled_ids` come from the session state, whatever the model passed, so the model cannot drop
 * provenance ({@link wireRecalledIds}). With `replaces`, the intent is `replace`
 * with the ETag of the recall that returned that ID.
 */
export async function proposeCandidate(
	runtime: MemoryRuntime,
	context: SessionContext,
	input: unknown,
): Promise<ProposeResult> {
	const parsed = MemoryCandidateSchema.safeParse(withAdapterFields(input));
	if (!parsed.success)
		return {
			status: "rejected",
			reason: "invalid_candidate",
			issues: issueList(parsed.error),
		};
	const candidate = parsed.data;
	const unsafe = textFields(candidate).find(
		([, text]) => findMemoryTextHazard(text) !== null,
	);
	if (unsafe)
		return { status: "rejected", reason: "unsafe_text", field: unsafe[0] };
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return { status: "rejected", reason: "memory_unavailable" };
	const state = await currentSession(runtime, context);
	if (!state?.turn) return { status: "rejected", reason: "no_turn" };
	if (state.stopped !== null || state.binding_id !== active.binding.binding_id)
		return { status: "rejected", reason: "memory_unavailable" };
	const recalledIds = new Set(
		state.recalled.map((snippet) => snippet.memory_id),
	);
	if (!candidate.recalled_ids.every((id) => recalledIds.has(id)))
		return { status: "rejected", reason: "recalled_ids_unknown" };
	const learning = textFingerprint(candidate.learning);
	if (
		state.recalled_fingerprints.includes(learning) ||
		state.recalled.some(
			(snippet) =>
				textFingerprint(snippet.condition) === learning ||
				textFingerprint(snippet.conclusion) === learning,
		)
	)
		return { status: "rejected", reason: "injected_fact" };
	if (onlyRecalledEvidence(candidate, state))
		return { status: "rejected", reason: "recalled_only_evidence" };
	const noise = await noiseRefusal(candidate, state, context.cwd);
	if (noise) return noise;
	const attestation = await attest(candidate, state, context.cwd);
	if (attestation === null)
		return {
			status: "rejected",
			reason: "evidence_unattested",
			message: UNATTESTED,
		};
	const prior = state.recalled.find(
		(snippet) => snippet.memory_id === candidate.replaces,
	);
	const entry: StagedEntry = {
		staging_id: randomHexId(runtime.random, 8),
		session_key: context.sessionKey,
		host_session_id: context.hostSessionId,
		binding_id: active.binding.binding_id,
		client_id: active.binding.client_id,
		created_at: runtime.now(),
		turn_id: state.turn.id,
		key: uuidV7(runtime.now(), runtime.random),
		intent: prior ? "replace" : "create",
		...(prior
			? { prior: { memory_id: prior.memory_id, etag: prior.etag } }
			: {}),
		recalled_ids: wireRecalledIds(state, prior?.memory_id),
		candidate,
		attestation,
		epoch: state.identity?.epoch ?? null,
		attempts: 0,
	};
	let staged: "staged" | "full";
	try {
		staged = await stageEntry(runtime, entry, MAX_STAGED_PER_SESSION);
	} catch {
		return { status: "rejected", reason: "staging_failed" };
	}
	return staged === "full"
		? { status: "rejected", reason: "staging_full" }
		: { status: "staged", staging_id: entry.staging_id };
}

/** Result of {@link observeTest}: recorded, or skipped with the reason. */
export type ObserveResult =
	| { status: "observed" }
	| { status: "skipped"; reason: TestRunRefusal };

/**
 * Record one test run from the host post-tool event. The host passes the raw fields, and
 * {@link classifyTestRun} decides. A refused run is skipped with its reason. A recorded run keeps
 * only the command, the outcome and the turn ID, never tool output. Keeps the newest 64.
 */
export async function observeTest(
	runtime: MemoryRuntime,
	context: SessionContext,
	run: TestRun,
): Promise<ObserveResult> {
	const refusal = classifyTestRun(run);
	if (refusal !== null) return { status: "skipped", reason: refusal };
	await updateSession(runtime, context, (current) => ({
		...current,
		tests: [
			...current.tests,
			{
				command: run.command,
				outcome: run.outcome,
				turn: current.turn?.id ?? null,
			},
		].slice(-MAX_OBSERVED_TESTS),
	}));
	return { status: "observed" };
}
