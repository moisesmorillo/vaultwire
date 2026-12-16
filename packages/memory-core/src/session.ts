/**
 * Per-session state of the adapter. Host wrappers name each session with a session key that
 * every process of that host session can compute: for example `claude-<CLAUDE_PID>`, because a
 * Claude Code hook and its plugin stdio server both see `CLAUDE_PID`. The state fixes the
 * session identity, the current turn, the snippets recalled in that turn and the observed tests.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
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

/**
 * Most recalled snippets that one turn keeps: three of the automatic recall, six of the two
 * deliberate recalls, and three of the recalls after failed commands.
 */
export const MAX_RECALLED_PER_TURN = 12;

/**
 * Most fingerprints of recalled text that one session keeps, for the injected-fact check. The
 * oldest fingerprint goes first. At twelve snippets per turn, this covers at least 10 turns.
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
	/**
	 * Attach to the state that a hook of this host session already stored. When true, a state
	 * change never starts a fresh state: a missing state, or a state of another host session
	 * under the same key, gives {@link SessionNotFoundError}. A process that learns the host
	 * session ID from the stored state, such as a plugin MCP server, sets it, so a late call
	 * never resets the state of a newer host session.
	 */
	attach?: boolean;
}

/** The state of an attached session context is missing or belongs to another host session. */
export class SessionNotFoundError extends Error {
	/** Make the error for the session key `sessionKey`. */
	constructor(sessionKey: string) {
		super(`No state of this host session under ${sessionKey}.`);
		this.name = "SessionNotFoundError";
	}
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
		tests: z.array(ObservedTestSchema).max(MAX_OBSERVED_TESTS),
	})
	.strict();

/** Session state of one host session. */
export type SessionState = z.infer<typeof SessionSchema>;
/** Session identity fixed at the first handshake. */
export type SessionIdentity = z.infer<typeof IdentitySchema>;
/** One snippet recalled in the current turn. */
export type RecalledSnippet = z.infer<typeof RecalledSchema>;

/**
 * True when `sessionKey` is a valid local session key: 1 to 128 characters of `[A-Za-z0-9_-]`.
 * A valid key can name a file and cannot leave its folder. Host packages use it for their own
 * files under a session key.
 */
export function isSessionKey(sessionKey: string): boolean {
	return /^[A-Za-z0-9_-]{1,128}$/.test(sessionKey);
}

/** Host prefix and host PID of a hook session key, or `undefined` for another form. */
export function hostOfKey(
	sessionKey: string,
): { prefix: string; pid: number } | undefined {
	const match = /^([a-z]+-)(\d{1,10})(?:-[0-9a-f]{16})?$/.exec(sessionKey);
	return match?.[1] && match[2]
		? { prefix: match[1], pid: Number(match[2]) }
		: undefined;
}

/** Refuse a session key that could leave the sessions directory. */
function checkSessionKey(sessionKey: string): string {
	if (!isSessionKey(sessionKey)) throw new Error("Invalid session key.");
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
 * ID, or a new session in the same host process), starts fresh. With `context.attach`, it
 * throws {@link SessionNotFoundError} instead and writes nothing. `change` returns the new
 * state. When `signal` aborts, the wait for the lock stops with an error and nothing is written.
 */
export async function updateSession(
	runtime: MemoryRuntime,
	context: SessionContext,
	change: (state: SessionState) => SessionState | Promise<SessionState>,
	signal?: AbortSignal,
): Promise<SessionState> {
	const path = sessionPath(runtime, context.sessionKey);
	/** Read, change and write the state. It runs under the lock. */
	const update = async () => {
		const stored = await readPrivateJson(path, SessionSchema);
		const matches = stored?.host_session_id === context.hostSessionId;
		if (context.attach === true && !matches)
			throw new SessionNotFoundError(context.sessionKey);
		const current = stored && matches ? stored : freshSession(context);
		const next = SessionSchema.parse(await change(current));
		await writePrivateJson(path, next);
		return next;
	};
	return withFileLock(`${path}.lock`, update, { signal });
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
 * cannot erase the state of a newer session under the same key. When `signal` aborts, the
 * lock wait stops with an error and nothing is written.
 */
export async function patchSession(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
	change: (state: SessionState) => SessionState,
	signal?: AbortSignal,
): Promise<void> {
	const path = sessionPath(runtime, sessionKey);
	await withFileLock(
		`${path}.lock`,
		async () => {
			const stored = await readPrivateJson(path, SessionSchema);
			if (stored?.host_session_id !== hostSessionId) return;
			await writePrivateJson(path, SessionSchema.parse(change(stored)));
		},
		{ signal },
	);
}

/**
 * Time of the last write of the state of `sessionKey`, in epoch milliseconds (file mtime), or
 * `undefined` when the key holds no state. A host uses it to reject a state file that is older
 * than the process that the key names, after a PID reuse. Throws for a key that could leave
 * the sessions directory.
 */
export async function sessionWrittenAt(
	runtime: MemoryRuntime,
	sessionKey: string,
): Promise<number | undefined> {
	const path = sessionPath(runtime, sessionKey);
	return (await stat(path).catch(() => undefined))?.mtimeMs;
}

/**
 * Host session ID that the last hook stored under `sessionKey`, or `undefined` when the key
 * holds no state. A process that never sees the host session ID, such as a plugin MCP server
 * that shares the session key with the hooks, uses it to build its {@link SessionContext}.
 * After the host starts a new session in the same process, it returns the new ID once a hook
 * of that session wrote its state. Throws for a key that could leave the sessions directory.
 */
export async function hostSessionOf(
	runtime: MemoryRuntime,
	sessionKey: string,
): Promise<string | undefined> {
	return (await readSession(runtime, sessionKey))?.host_session_id;
}
