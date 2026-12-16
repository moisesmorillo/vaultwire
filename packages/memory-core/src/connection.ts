/**
 * HTTP client of a long-lived memory process. It keeps one idle connection open between two
 * prompts, because the global `fetch` of Node closes an idle connection after a few seconds, and
 * a new TLS connection costs two round trips. The connection carries no identity: each request
 * sends its own bearer token.
 *
 * Only the handshake and the recall use a kept connection. A kept connection can be closed by
 * the server at the moment of a send, and the client then cannot know whether the server saw
 * the request. A second handshake does no harm. A second recall reads the same data, but the
 * service can count it twice: the session then has one recall less, and the service can refuse
 * the second send as a repeat in the same turn. The user then loses the memory of that prompt,
 * as without the second send. A refresh token works one time only,
 * so a token request always gets a new connection and one send. A capture does the same.
 *
 * A reply keeps its status, its body, its content type and `MEMORY_FEATURES_HEADER`. The client
 * drops each other header.
 * @packageDocumentation
 */
import * as http from "node:http";
import * as https from "node:https";
import { performance } from "node:perf_hooks";
import { MEMORY_PATHS } from "@memory-core/oauth";
import { MEMORY_FEATURES_HEADER } from "@vaultwire/protocol";

/**
 * Longest idle time of a kept connection, in milliseconds. The Cloudflare edge kept an idle
 * connection for 390 seconds and closed it before 450 seconds (measurement, 2026-12-15).
 */
export const KEEP_CONNECTION_MS = 300_000;

/** Largest reply body that the client reads, in bytes. */
const MAX_REPLY_BYTES = 4 * 1024 * 1024;

/** Longest wait for the request that opens a connection early, in milliseconds. */
const WARM_TIMEOUT_MS = 5_000;

/** Public metadata path of the memory resource (RFC 9728). It needs no token. */
const WARM_PATH = "/.well-known/oauth-protected-resource/memory";

/** Paths that can use a kept connection and can be sent again. */
const REPEATABLE: ReadonlySet<string> = new Set([
	MEMORY_PATHS.handshake,
	MEMORY_PATHS.recall,
	WARM_PATH,
]);

/**
 * Times of one request, in milliseconds. It holds a path, flags and numbers only, never a term,
 * a token or a host name.
 */
export interface RequestTiming {
	/** Request path. */
	path: string;
	/** Whether the request used a connection that was already open. */
	reused: boolean;
	/** Time to an open connection: name lookup, TCP and TLS. Near 0 for a reused one. */
	connect_ms: number;
	/** Time to write the request. */
	send_ms: number;
	/** Time from the last request byte to the first reply byte, or to the failure. */
	wait_ms: number;
	/** HTTP status, or `null` when no reply came. */
	status: number | null;
}

/** Options of {@link createKeptClient}. */
export interface KeptClientOptions {
	/** Wall clock in milliseconds. It moves during a sleep of the machine, unlike a timer. */
	now?: () => number;
	/** Receives the times of each finished or failed request. */
	onTiming?: (timing: RequestTiming) => void;
}

/** Client with a kept connection. */
export interface KeptClient {
	/** Drop-in `fetch` for the requests of the memory core: text bodies and no redirect. */
	fetch: typeof fetch;
	/**
	 * Open a connection to `origin` before the first request needs it. It sends nothing when one
	 * is open, because the warm request could then take it from that request. It never throws.
	 */
	warm: (origin: string) => Promise<void>;
	/** Close the idle connections and let the open requests end. */
	close: () => void;
}

/** One attempt that failed on a reused connection before any reply byte. */
class StaleConnectionError extends Error {}

/** The two agents of one client generation. */
interface Agents {
	/** Agent for `http:` origins, such as a local Worker. */
	plain: http.Agent;
	/** Agent for `https:` origins. */
	tls: https.Agent;
}

/** New agents that keep at most one idle connection each. */
function newAgents(): Agents {
	const options = {
		keepAlive: true,
		maxFreeSockets: 1,
		timeout: KEEP_CONNECTION_MS,
	};
	return { plain: new http.Agent(options), tls: new https.Agent(options) };
}

/** Close the idle sockets of `agents`. A request that is still open keeps its socket. */
function closeIdle(agents: Agents): void {
	for (const agent of [agents.plain, agents.tls])
		for (const sockets of Object.values(agent.freeSockets))
			for (const socket of sockets ?? []) socket.destroy();
}

/** Whether `agents` hold an idle or a used connection to `origin`. */
function connectedTo(agents: Agents, origin: URL): boolean {
	const secure = origin.protocol === "https:";
	const agent = secure ? agents.tls : agents.plain;
	const name = `${origin.hostname}:${origin.port || (secure ? 443 : 80)}:`;
	return [agent.freeSockets, agent.sockets].some((pool) =>
		Object.keys(pool).some((key) => key.startsWith(name)),
	);
}

/** Create one client. It opens no connection until the first request or {@link KeptClient.warm}. */
export function createKeptClient(options: KeptClientOptions = {}): KeptClient {
	const now = options.now ?? (() => Date.now());
	let agents = newAgents();
	let lastUse = now();

	/**
	 * Agents for a request now. After a gap longer than the keep time on the wall clock, the old
	 * sockets go. An agent timer does not run while the machine sleeps, so it cannot do this.
	 */
	const currentAgents = (): Agents => {
		const time = now();
		if (time - lastUse > KEEP_CONNECTION_MS || time < lastUse) {
			closeIdle(agents);
			agents = newAgents();
		}
		lastUse = time;
		return agents;
	};

	/** Send one request one time. `agent` is `false` for a connection of its own. */
	const attempt = (
		url: URL,
		init: RequestInit,
		agent: http.Agent | false,
	): Promise<Response> =>
		new Promise((resolve, reject) => {
			const started = performance.now();
			let connected = started;
			let sent: number | undefined;
			let replied: number | undefined;
			const request = (url.protocol === "https:" ? https : http).request(url, {
				method: init.method ?? "GET",
				agent,
				signal: init.signal ?? undefined,
				headers: {
					accept: "*/*",
					"user-agent": "vaultwire-memory",
					...Object.fromEntries(new Headers(init.headers)),
				},
			});
			/** Report the phases. A phase that did not start counts 0. */
			const report = (status: number | null) => {
				const end = replied ?? performance.now();
				options.onTiming?.({
					path: url.pathname,
					reused: request.reusedSocket,
					connect_ms: connected - started,
					send_ms: (sent ?? connected) - connected,
					wait_ms: end - (sent ?? connected),
					status,
				});
			};
			request.on("socket", (socket) => {
				connected = performance.now();
				if (!socket.connecting) return;
				socket.once(
					url.protocol === "https:" ? "secureConnect" : "connect",
					() => {
						connected = performance.now();
					},
				);
			});
			request.on("finish", () => {
				// The request can finish into the buffer before the connection is open.
				sent = Math.max(performance.now(), connected);
			});
			request.on("error", (error) => {
				report(null);
				const stale =
					request.reusedSocket &&
					replied === undefined &&
					init.signal?.aborted !== true;
				reject(stale ? new StaleConnectionError() : error);
			});
			request.on("response", (response) => {
				replied = performance.now();
				if (sent !== undefined) sent = Math.max(sent, connected);
				const chunks: Buffer[] = [];
				let size = 0;
				response.on("data", (chunk: Buffer) => {
					size += chunk.byteLength;
					if (size > MAX_REPLY_BYTES)
						response.destroy(new Error("The reply is too large."));
					else chunks.push(chunk);
				});
				response.on("error", (error) => {
					report(null);
					reject(error);
				});
				response.on("end", () => {
					const status = response.statusCode ?? 500;
					report(status);
					// A throw in this listener would end the process.
					if (status < 200 || status > 599) {
						reject(new Error("The reply has an unknown status."));
						return;
					}
					const empty = status === 204 || status === 205 || status === 304;
					const features =
						response.headers[MEMORY_FEATURES_HEADER.toLowerCase()];
					resolve(
						new Response(empty ? null : Buffer.concat(chunks), {
							status,
							headers: {
								"content-type":
									response.headers["content-type"] ??
									"application/octet-stream",
								...(typeof features === "string"
									? { [MEMORY_FEATURES_HEADER]: features }
									: {}),
							},
						}),
					);
				});
			});
			request.end(typeof init.body === "string" ? init.body : undefined);
		});

	/** Send one request, and send it one more time after a stale kept connection. */
	const send = async (
		input: string | URL | Request,
		init: RequestInit = {},
	): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (!REPEATABLE.has(url.pathname)) return attempt(url, init, false);
		const { plain, tls } = currentAgents();
		const agent = url.protocol === "https:" ? tls : plain;
		try {
			return await attempt(url, init, agent);
		} catch (error) {
			if (!(error instanceof StaleConnectionError)) throw error;
			// A connection of its own cannot be stale, so there is no third send.
			return attempt(url, init, false);
		}
	};

	return {
		fetch: send as typeof fetch,
		warm: async (origin) => {
			try {
				if (connectedTo(currentAgents(), new URL(origin))) return;
				await send(`${origin}${WARM_PATH}`, {
					signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
				});
			} catch {
				// The first request then opens the connection.
			}
		},
		close: () => closeIdle(agents),
	};
}
