/**
 * Parts of a memory process that lives as long as its host session: the plugin MCP server of
 * Claude Code and Codex, and the Pi extension. It keeps a connection open, refreshes the grant
 * token before it expires, and takes the host events of the plugin hooks.
 *
 * The process opens no socket, port or file endpoint for the events. They come through the
 * standard input of the MCP server, which only the host that started it can write.
 * @packageDocumentation
 */
import { appendFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { activeBinding } from "@memory-core/binding";
import {
	createKeptClient,
	type KeptClient,
	type RequestTiming,
} from "@memory-core/connection";
import { settlePendingFlush } from "@memory-core/flush";
import { claimNotice, noticeShown } from "@memory-core/notices";
import { grantToken, settlePendingRefresh } from "@memory-core/oauth";
import { turnStarted } from "@memory-core/recall";
import { defaultRuntime, type MemoryRuntime } from "@memory-core/runtime";
import { type SessionContext, sessionWrittenAt } from "@memory-core/session";
import { turnSkipped } from "@memory-core/skipped-turn";
import { listBindings, readTokens } from "@memory-core/store";

/** Name of the MCP tool that the plugin hooks call. `tools/list` never shows it. */
export const HOST_EVENT_TOOL = "host_event";

/** A resident process refreshes the token this many milliseconds before it expires. */
export const REFRESH_AHEAD_MS = 10 * 60_000;

/**
 * Time after the last host event during which a resident process refreshes the token, in
 * milliseconds: 2 hours. It covers a meal or a meeting. With tokens of one hour, an abandoned
 * session makes at most three requests and then stops.
 */
export const IDLE_REFRESH_LIMIT_MS = 2 * 60 * 60_000;

/** Time between two checks of the token age, in milliseconds. */
export const CHECK_INTERVAL_MS = 30_000;

/** A gap between two checks over this many milliseconds means that the machine slept. */
const SLEEP_GAP_MS = 4 * CHECK_INTERVAL_MS;

/** Time after a wake during which an idle session can try its one refresh, in milliseconds. */
const WAKE_WINDOW_MS = 3 * 60_000;

/** Wait after a failed refresh of a session in use, in milliseconds. */
const RETRY_MS = 4 * 60_000;

/**
 * Wait after a failed refresh when no prompt can use the token: after its expiry, and in the
 * wake window. It is shorter than {@link CHECK_INTERVAL_MS}, so each check tries again.
 */
const SHORT_RETRY_MS = 20_000;

/** Environment variable with the absolute path of the request time log. Absent in normal use. */
export const TIMINGS_ENV = "VAULTWIRE_MEMORY_TIMINGS";

/** Background refresh of the token of one host session. */
export interface TokenKeeper {
	/** Record one host event in the checkout at `cwd`. It returns at once. */
	touch: (cwd: string) => void;
	/** Refresh the token when it is time. Two calls at once run one check. It never throws. */
	check: () => Promise<void>;
	/** Start the checks every {@link CHECK_INTERVAL_MS}. The timer never keeps the process. */
	start: () => void;
	/** Stop the checks. An open refresh goes on, and `settlePendingRefresh` waits for it. */
	stop: () => void;
}

/** Result of one refresh check. */
interface RefreshCheck {
	/** Whether the stored token is good for more than {@link REFRESH_AHEAD_MS}. */
	ready: boolean;
	/** Expiry time of the stored token, or `undefined` without a token that can work. */
	expiresAt?: number;
}

/**
 * Refresh the token of the checkout at `cwd` when it expires within {@link REFRESH_AHEAD_MS}.
 * A checkout without a binding, and a grant that the service refused, have no expiry time. It uses the same lock file as every other refresh, and it reads the
 * stored token again under that lock. So two processes never spend one refresh token twice.
 */
async function refreshAhead(
	runtime: MemoryRuntime,
	cwd: string,
): Promise<RefreshCheck> {
	const active = await activeBinding(runtime, cwd);
	if (!active.ok) return { ready: false };
	const grant = await grantToken(
		runtime,
		active.binding,
		undefined,
		REFRESH_AHEAD_MS,
	);
	if (!grant.ok && grant.reason === "refused") return { ready: false };
	const tokens = await readTokens(runtime, active.binding.binding_id);
	return { ready: grant.ok, expiresAt: tokens?.expires_at };
}

/**
 * Create the token keeper of one host session.
 *
 * - It works only after the first host event, and until {@link IDLE_REFRESH_LIMIT_MS} after the
 *   last one.
 * - After a sleep of the machine, an idle session gets one successful refresh. The next one
 *   needs a host event, so a machine that wakes for maintenance at night does not refresh for
 *   ever.
 * - After a failed refresh it tries again in 4 minutes while the token is still good, and at
 *   each check after its expiry. After a refused refresh it asks again after 10
 *   minutes. A grant that the owner revoked gets no more requests.
 * - It keeps no token. Only the expiry time stays in memory.
 *
 * @param onWake - Runs at the first check after a sleep of the machine. A caller closes its idle
 * connections there, because the network dropped them without a message.
 */
export function createTokenKeeper(
	runtime: MemoryRuntime,
	onWake: () => void = () => {},
): TokenKeeper {
	let cwd: string | undefined;
	let lastEvent = 0;
	let lastCheck = runtime.now();
	let due = 0;
	let wakeUsed = false;
	let wakeUntil = 0;
	let running: Promise<void> | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;

	/** Body of one check. */
	const run = async (): Promise<void> => {
		const now = runtime.now();
		if (now - lastCheck > SLEEP_GAP_MS) {
			wakeUntil = now + WAKE_WINDOW_MS;
			onWake();
		}
		lastCheck = now;
		if (cwd === undefined || now < due) return;
		const idle = now - lastEvent > IDLE_REFRESH_LIMIT_MS;
		if (idle && (wakeUsed || now > wakeUntil)) return;
		due = now + (idle ? SHORT_RETRY_MS : RETRY_MS);
		const { ready, expiresAt } = await refreshAhead(runtime, cwd);
		if (expiresAt === undefined) return;
		if (ready) {
			due = expiresAt - REFRESH_AHEAD_MS;
			if (idle) wakeUsed = true;
		} else if (expiresAt <= now) due = now + SHORT_RETRY_MS;
	};

	/** Run one check, or join the open one. A failure waits for the next check. */
	const check = (): Promise<void> => {
		running ??= run()
			.catch(() => {})
			.finally(() => {
				running = undefined;
			});
		return running;
	};

	return {
		touch: (next) => {
			if (next !== cwd) due = 0;
			cwd = next;
			lastEvent = runtime.now();
			wakeUsed = false;
		},
		check,
		start: () => {
			timer ??= setInterval(() => void check(), CHECK_INTERVAL_MS);
			timer.unref();
		},
		stop: () => {
			clearInterval(timer);
			timer = undefined;
		},
	};
}

/** Line for a session whose hooks get no answer from the memory server. */
export const SERVER_MISSING_NOTICE =
	"Vaultwire memory is off in this session: its memory server does not answer. Start a new session to turn it on.";

/** Line for a first prompt that the memory server did not answer in time. */
export const LATE_START_NOTICE =
	"Vaultwire memory was not ready for this prompt. It helps from the next prompt on.";

/** Wait for the first turn of a session, in milliseconds: the server can still start. */
const FIRST_TURN_WAIT_MS = 3_200;

/** Wait for a later turn, in milliseconds. A server that runs opens a turn in some 30 ms. */
const NEXT_TURN_WAIT_MS = 1_000;

/**
 * Age of a turn at the start of {@link checkResident} that still proves a living server, in
 * milliseconds. The server can open a turn while the check process starts.
 */
const RECENT_TURN_MS = 1_000;

/** Time between two reads of the session state in {@link checkResident}, in milliseconds. */
const TURN_POLL_MS = 25;

/**
 * Check from a separate hook process that the memory server opened the turn `turnId`. It runs
 * beside the prompt event, so it adds no wait while the server works. It finds each way to stop:
 * a server that ended, a host without MCP tool hooks, and a server of an older plugin version
 * that does not know the event.
 *
 * A server that opens another turn of the session during the check lives too, so it gives no
 * line. The host can send two prompts with one session ID at the same time. A server that took
 * the prompt and opened no turn left a marker (`noteSkippedTurn`), and that gives no line either.
 *
 * Returns one line for the user, or `undefined`. A first prompt without an answer gives
 * {@link LATE_START_NOTICE}, because the server can still start. The next prompt without an
 * answer gives {@link SERVER_MISSING_NOTICE}. Each line comes one time per host session, and
 * after the second one there is no more wait. A checkout without a binding gives nothing.
 */
export async function checkResident(
	runtime: MemoryRuntime,
	context: SessionContext,
	turnId: string,
	limits: { firstMs?: number; nextMs?: number } = {},
): Promise<string | undefined> {
	const { hostSessionId } = context;
	if (await noticeShown(runtime, "server_missing", hostSessionId))
		return undefined;
	if (!(await activeBinding(runtime, context.cwd)).ok) return undefined;
	const late = await noticeShown(runtime, "late_start", hostSessionId);
	const started = performance.now();
	const recent = Date.now() - RECENT_TURN_MS;
	for (;;) {
		const turn = await turnStarted(runtime, context, turnId);
		if (turn === "started") return undefined;
		if (await turnSkipped(runtime, hostSessionId, turnId)) return undefined;
		// The session start also writes the state, but it opens no turn.
		if (
			turn === "other_turn" &&
			((await sessionWrittenAt(runtime, context.sessionKey)) ?? 0) >= recent
		)
			return undefined;
		const first = turn === "no_turn" && !late;
		const limit = first
			? (limits.firstMs ?? FIRST_TURN_WAIT_MS)
			: (limits.nextMs ?? NEXT_TURN_WAIT_MS);
		if (performance.now() - started < limit) {
			await sleep(TURN_POLL_MS);
			continue;
		}
		const kind = first ? "late_start" : "server_missing";
		if (!(await claimNotice(runtime, kind, hostSessionId))) return undefined;
		return first ? LATE_START_NOTICE : SERVER_MISSING_NOTICE;
	}
}

/** Runtime of a resident process with its kept connection. */
export interface ResidentRuntime {
	/** Core runtime whose `fetch` keeps one connection open. */
	runtime: MemoryRuntime;
	/** The client, for the end of the process and for a wake of the machine. */
	client: KeptClient;
	/**
	 * Open the connection for the checkout at `cwd` before its first prompt. Without a binding it
	 * makes no request. It never throws.
	 */
	warm: (cwd: string) => Promise<void>;
	/**
	 * Open the connection before the host names a checkout. It does so only when all bindings of
	 * this machine name one origin, because only then the next checkout is sure to use it. The
	 * request holds no token and no repository name. It never throws.
	 */
	warmSingleOrigin: () => Promise<void>;
}

/**
 * Writer of the request times to the file that {@link TIMINGS_ENV} names, or `undefined` without
 * the variable. One JSON line for each request, with the wall time and a {@link RequestTiming}.
 * A failed write is ignored.
 */
function timingWriter(
	env: NodeJS.ProcessEnv,
): ((timing: RequestTiming) => void) | undefined {
	const path = env[TIMINGS_ENV];
	if (path === undefined || !isAbsolute(path)) return undefined;
	return (timing) => {
		const line = JSON.stringify({ at: Date.now(), ...timing });
		void appendFile(path, `${line}\n`, { mode: 0o600 }).catch(() => {});
	};
}

/**
 * Build the production runtime of a resident process. With `NODE_USE_ENV_PROXY` the global
 * `fetch` stays, because only that client follows the proxy variables.
 */
export async function residentRuntime(
	env: NodeJS.ProcessEnv = process.env,
): Promise<ResidentRuntime> {
	const base = await defaultRuntime();
	const client = createKeptClient({ onTiming: timingWriter(env) });
	const proxied = Boolean(env.NODE_USE_ENV_PROXY);
	const runtime = proxied ? base : { ...base, fetch: client.fetch };
	return {
		runtime,
		client,
		warm: async (cwd) => {
			const active = await activeBinding(runtime, cwd).catch(() => undefined);
			if (!proxied && active?.ok) await client.warm(active.binding.origin);
		},
		warmSingleOrigin: async () => {
			if (proxied) return;
			const bindings = await listBindings(runtime).catch(() => []);
			const [origin, ...others] = new Set(bindings.map((item) => item.origin));
			if (origin !== undefined && others.length === 0)
				await client.warm(origin);
		},
	};
}

/** Longest wait for each kind of open work at the process end, in milliseconds. */
const END_SETTLE_MS = 5_000;

/**
 * End this MCP server process with its host: at the end of standard input, and at `SIGTERM` or
 * `SIGINT`. It calls `stop`, waits for the open local writes and for an open token refresh, and
 * exits. A host can still kill the process during that wait. No entry is lost, because the
 * staging store is on disk, and the service accepts the last refresh token until the new one
 * is in use.
 */
export function exitWithHost(stop: () => void): void {
	let ending = false;
	/** Run the end one time. */
	const end = async (): Promise<void> => {
		if (ending) return;
		ending = true;
		try {
			stop();
		} catch {
			// The process ends in each case.
		}
		await settlePendingFlush(END_SETTLE_MS);
		await settlePendingRefresh(END_SETTLE_MS);
		process.exit(0);
	};
	for (const signal of ["SIGTERM", "SIGINT"] as const)
		process.on(signal, () => void end());
	process.stdin.once("end", () => void end());
	process.stdin.once("close", () => void end());
}

/** The part of an MCP transport that {@link serveHostEvents} uses. */
export interface HostEventTransport {
	/** Handler of one incoming message. The MCP server sets it when it connects. */
	onmessage?: ((message: never, extra?: never) => void) | undefined;
	/** Send one message to the host. */
	send: (message: never) => Promise<void>;
}

/** One `tools/call` request for the host event tool. */
interface HostEventCall {
	/** JSON-RPC request ID. */
	id: string | number;
	/** Call parameters. */
	params: { arguments?: unknown; _meta?: { threadId?: unknown } };
}

/**
 * Metadata keys that mark a call from the model: the first one from Claude Code, the others from
 * Codex. A hook call has none of them (probe with Claude Code 2.1.348 and Codex 0.177.4,
 * 2026-12-15).
 */
const MODEL_CALL_KEYS = [
	"claudecode/toolUseId",
	"callId",
	"x-codex-turn-metadata",
] as const;

/** Whether `message` is a `tools/call` request of a hook for {@link HOST_EVENT_TOOL}. */
function isHostEventCall(message: unknown): message is HostEventCall {
	const call = message as {
		id?: unknown;
		method?: unknown;
		params?: { name?: unknown; _meta?: object };
	} | null;
	return (
		(typeof call?.id === "string" || typeof call?.id === "number") &&
		call.method === "tools/call" &&
		call.params?.name === HOST_EVENT_TOOL &&
		!MODEL_CALL_KEYS.some((key) => key in (call.params?._meta ?? {}))
	);
}

/**
 * Take the {@link HOST_EVENT_TOOL} calls of the connected `transport` before its MCP server sees
 * them. Every other message goes to the server. So the tool is not in `tools/list`, and a host
 * refuses a model call to it (probe with Claude Code 2.1.348 and Codex 0.177.4, 2026-12-15). As a
 * second barrier, a call with the marks of a model call also goes to the server, which does not
 * know the tool.
 *
 * `handle` gets the raw arguments, and the thread of the call when the host names one. Codex
 * does, and the thread of a subagent is not its `session_id`. The reply is one text block with the JSON of its output, or
 * `{}` for no output and for a failure, so a hook never gets an error text.
 */
export function serveHostEvents(
	transport: HostEventTransport,
	handle: (
		input: unknown,
		threadId: string | undefined,
	) => Promise<object | undefined>,
): void {
	const next = transport.onmessage as
		| ((message: unknown, extra?: unknown) => void)
		| undefined;
	const send = transport.send.bind(transport) as (
		message: unknown,
	) => Promise<void>;
	/** Run one event and send its reply. */
	const answer = async (call: HostEventCall): Promise<void> => {
		const thread = call.params._meta?.threadId;
		const output = await handle(
			call.params.arguments,
			typeof thread === "string" ? thread : undefined,
		).catch(() => undefined);
		await send({
			jsonrpc: "2.0",
			id: call.id,
			result: {
				content: [{ type: "text", text: JSON.stringify(output ?? {}) }],
			},
		}).catch(() => {});
	};
	transport.onmessage = ((message: unknown, extra?: unknown) => {
		if (isHostEventCall(message)) void answer(message);
		else next?.(message, extra);
	}) as HostEventTransport["onmessage"];
}
