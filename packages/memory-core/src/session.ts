/**
 * Per-session state of the adapter. Host wrappers name each session with a session key that
 * every process of that host session can compute: for example `claude-<CLAUDE_PID>`, because a
 * Claude Code hook and its plugin stdio server both see `CLAUDE_PID`. The state fixes the
 * session identity, the current turn, the snippets recalled in that turn and the observed tests.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";
import { z } from "zod";

/** Most observed test rows that one session keeps. The oldest row goes first. */
export const MAX_OBSERVED_TESTS = 64;

/** Most recalled snippets that one turn keeps: one automatic and two deliberate recalls. */
export const MAX_RECALLED_PER_TURN = 9;

/**
 * Most fingerprints of recalled text that one session keeps, for the injected-fact check. The
 * oldest fingerprint goes first. At nine snippets per turn, this covers at least 28 turns.
 */
export const MAX_RECALLED_FINGERPRINTS = 256;

/** Deliberate recalls allowed per turn. */
export const MAX_DELIBERATE_PER_TURN = 2;

/**
 * Host context of one adapter call. `sessionKey` selects the local state files.
 * `hostSessionId` is the host's own session ID, which the server receives.
 */
export interface SessionContext {
	/** Local session key: 1 to 128 characters of `[A-Za-z0-9_-]`. */
	sessionKey: string;
	/** Host session ID, 8 to 128 URL-safe characters. */
	hostSessionId: string;
	/** Working directory of the host when it called the adapter. */
	cwd: string;
}

/**
 * Fixed session identity, set by the first successful handshake: environment (origin),
 * installation, repository binding, project ID, grant reference (client ID) and the epoch.
 */
const IdentitySchema = z
	.object({
		origin: z.string(),
		installation_id: z.string(),
		binding_id: z.string(),
		project_id: z.string(),
		client_id: z.string(),
		epoch: z.string(),
		scope_label: z.string(),
	})
	.strict();

/** One snippet recalled in the current turn: its ID, ETag and text, for replace and checks. */
const RecalledSchema = z
	.object({
		memory_id: z.string(),
		etag: z.string(),
		condition: z.string(),
		conclusion: z.string(),
	})
	.strict();

/** One observed test command and its outcome. No output is ever kept. */
const ObservedTestSchema = z
	.object({
		command: z.string(),
		outcome: z.enum(["pass", "fail"]),
		turn: z.string().nullable(),
	})
	.strict();

/**
 * Stored session state.
 *
 * - `recalled`: snippets of the current turn, with ETags for `replaces` and `recalled_ids`.
 * - `recalled_fingerprints`: SHA-256 of each condition and conclusion recalled in this
 *   session, in any turn, for the injected-fact check. It holds no text.
 * - `staged_total`: candidates that this session ever staged, also the ones that a flush
 *   already sent. It enforces the capture limit of 32 per session.
 */
const SessionSchema = z
	.object({
		version: z.literal(1),
		session_key: z.string(),
		host_session_id: z.string(),
		binding_id: z.string().nullable(),
		identity: IdentitySchema.nullable(),
		stopped: z.enum(["project_changed"]).nullable(),
		notice_shown: z.boolean(),
		turn: z
			.object({ index: z.number().int(), id: z.string() })
			.strict()
			.nullable(),
		deliberate: z.number().int().nonnegative(),
		recalled: z.array(RecalledSchema).max(MAX_RECALLED_PER_TURN),
		recalled_fingerprints: z
			.array(z.string().regex(/^[0-9a-f]{64}$/))
			.max(MAX_RECALLED_FINGERPRINTS)
			.default([]),
		staged_total: z.number().int().nonnegative().default(0),
		tests: z.array(ObservedTestSchema).max(MAX_OBSERVED_TESTS),
	})
	.strict();

/** Session state of one host session. */
export type SessionState = z.infer<typeof SessionSchema>;
/** Session identity fixed at the first handshake. */
export type SessionIdentity = z.infer<typeof IdentitySchema>;
/** One snippet recalled in the current turn. */
export type RecalledSnippet = z.infer<typeof RecalledSchema>;

/** Refuse a session key that could leave the sessions directory. */
function checkSessionKey(sessionKey: string): string {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionKey))
		throw new Error("Invalid session key.");
	return sessionKey;
}

/** Path of the state file of one session key. */
function sessionPath(runtime: MemoryRuntime, sessionKey: string): string {
	return join(
		runtime.directories.state,
		"sessions",
		`${checkSessionKey(sessionKey)}.json`,
	);
}

/** Empty state for a new host session. */
function freshSession(context: SessionContext): SessionState {
	return {
		version: 1,
		session_key: context.sessionKey,
		host_session_id: context.hostSessionId,
		binding_id: null,
		identity: null,
		stopped: null,
		notice_shown: false,
		turn: null,
		deliberate: 0,
		recalled: [],
		recalled_fingerprints: [],
		staged_total: 0,
		tests: [],
	};
}

/**
 * Fingerprint of one recalled or proposed text: SHA-256 hex of the NFC text with collapsed
 * white space, trimmed and in lower case. Equal fingerprints mean equal text for the
 * injected-fact check.
 */
export function textFingerprint(text: string): string {
	const comparable = text
		.normalize("NFC")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
	return createHash("sha256").update(comparable, "utf8").digest("hex");
}

/** Read the state of one session key, or `undefined`. */
export async function readSession(
	runtime: MemoryRuntime,
	sessionKey: string,
): Promise<SessionState | undefined> {
	return readPrivateJson(sessionPath(runtime, sessionKey), SessionSchema);
}

/**
 * Change the state of the session of `context` under its lock and return the new state.
 * A missing state, or a state of another host session under the same key (a reused process
 * ID, or a new session in the same host process), starts fresh. `change` returns the new state.
 */
export async function updateSession(
	runtime: MemoryRuntime,
	context: SessionContext,
	change: (state: SessionState) => SessionState | Promise<SessionState>,
): Promise<SessionState> {
	const path = sessionPath(runtime, context.sessionKey);
	return withFileLock(`${path}.lock`, async () => {
		const stored = await readPrivateJson(path, SessionSchema);
		const current =
			stored && stored.host_session_id === context.hostSessionId
				? stored
				: freshSession(context);
		const next = SessionSchema.parse(await change(current));
		await writePrivateJson(path, next);
		return next;
	});
}

/**
 * Read the state of the session of `context`, or `undefined` when the key holds no state or
 * holds another host session.
 */
export async function currentSession(
	runtime: MemoryRuntime,
	context: SessionContext,
): Promise<SessionState | undefined> {
	const stored = await readSession(runtime, context.sessionKey);
	return stored && stored.host_session_id === context.hostSessionId
		? stored
		: undefined;
}

/**
 * Change the stored state of `sessionKey` only when it belongs to `hostSessionId`. Unlike
 * {@link updateSession}, it never starts a fresh state, so a late call for an old session
 * cannot erase the state of a newer session under the same key.
 */
export async function patchSession(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
	change: (state: SessionState) => SessionState,
): Promise<void> {
	const path = sessionPath(runtime, sessionKey);
	await withFileLock(`${path}.lock`, async () => {
		const stored = await readPrivateJson(path, SessionSchema);
		if (stored?.host_session_id !== hostSessionId) return;
		await writePrivateJson(path, SessionSchema.parse(change(stored)));
	});
}
