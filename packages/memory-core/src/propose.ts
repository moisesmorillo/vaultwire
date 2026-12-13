/**
 * The local staging-only tool `memory_propose` and the test evidence observer (agent-memory
 * spec, "Candidate channel and schema"). Staging holds no credential, sends nothing, and never
 * reports "saved". The checks run in a fixed order, and the first failure decides the reason.
 * @packageDocumentation
 */

import { activeBinding } from "@memory-core/binding";
import { randomHexId, uuidV7 } from "@memory-core/ids";
import { commitExists } from "@memory-core/repository";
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
	updateStaged,
} from "@memory-core/staging";
import {
	findMemoryTextHazard,
	type MemoryCandidate,
	MemoryCandidateSchema,
} from "@vaultwire/protocol";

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
	| "evidence_unattested"
	| "staging_full";

/** Result of `memory_propose`: a local staging ID, or a refusal. */
export type ProposeResult =
	| { status: "staged"; staging_id: string }
	| {
			status: "rejected";
			reason: ProposeRefusal;
			/** Field that failed the safety check, for `unsafe_text`. */
			field?: string;
			/** Schema issue paths and codes, for `invalid_candidate`. Never input values. */
			issues?: string[];
	  };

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

/**
 * Validate one model-supplied candidate and stage it for the turn-end flush.
 *
 * Check order:
 * 1. The candidate schema.
 * 2. Secret, credential and instruction shapes in every text field.
 * 3. A bound repository and a current turn of this session.
 * 4. `recalled_ids` that this turn recalled. A foreign ID fails.
 * 5. A `learning` that is not the condition or conclusion of a snippet that this session
 *    recalled in any turn.
 * 6. Evidence that is not only recalled text.
 * 7. Adapter attestation of each evidence item.
 * 8. The limit of 32 candidates for each session. Every candidate that the session ever
 *    staged counts, also one that a flush already sent.
 *
 * The staged entry gets a UUIDv7 operation key and its preconditions before any send. Its
 * `recalled_ids` are every ID that this turn recalled, from the session state, whatever the
 * model passed, so the model cannot drop provenance. With `replaces`, the intent is `replace`
 * with the ETag of the recall that returned that ID.
 */
export async function proposeCandidate(
	runtime: MemoryRuntime,
	context: SessionContext,
	input: unknown,
): Promise<ProposeResult> {
	const parsed = MemoryCandidateSchema.safeParse(input);
	if (!parsed.success)
		return {
			status: "rejected",
			reason: "invalid_candidate",
			issues: parsed.error.issues.map(
				(issue) => `${issue.path.join(".")}: ${issue.code}`,
			),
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
	const attestation = await attest(candidate, state, context.cwd);
	if (attestation === null)
		return { status: "rejected", reason: "evidence_unattested" };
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
		recalled_ids: state.recalled.map((snippet) => snippet.memory_id),
		candidate,
		attestation,
		epoch: state.identity?.epoch ?? null,
		attempts: 0,
	};
	let full = false;
	await updateSession(runtime, context, (current) => {
		full = current.staged_total >= MAX_STAGED_PER_SESSION;
		return full
			? current
			: { ...current, staged_total: current.staged_total + 1 };
	});
	if (full) return { status: "rejected", reason: "staging_full" };
	await updateStaged(runtime, context.sessionKey, (entries) => ({
		entries: [...entries, entry],
		result: undefined,
	}));
	return { status: "staged", staging_id: entry.staging_id };
}

/**
 * Record one test command and its outcome from the host post-tool event. Keeps only those two
 * values and the turn ID, never tool output. Skips a command longer than 256 UTF-8 bytes or
 * one that fails the safety check, because no candidate could cite it. Keeps the newest 64.
 */
export async function observeTest(
	runtime: MemoryRuntime,
	context: SessionContext,
	test: { command: string; outcome: "pass" | "fail" },
): Promise<void> {
	if (
		test.command === "" ||
		new TextEncoder().encode(test.command).byteLength > 256 ||
		findMemoryTextHazard(test.command) !== null
	)
		return;
	await updateSession(runtime, context, (current) => ({
		...current,
		tests: [
			...current.tests,
			{
				command: test.command,
				outcome: test.outcome,
				turn: current.turn?.id ?? null,
			},
		].slice(-MAX_OBSERVED_TESTS),
	}));
}
