/**
 * Test fixtures of the memory core, also published as the test-only export
 * `@vaultwire/memory-core/testing`: the fake memory service, the test runtime and the
 * repository helpers. Host packages use it in their tests only. Production source never imports
 * it, because it imports `vitest` and starts loopback servers.
 * @packageDocumentation
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { settlePendingFlush } from "@memory-core/flush";
import type { MemoryRuntime } from "@memory-core/runtime";
import { FileSecretStore, type SecretStore } from "@memory-core/secrets";
import {
	MEMORY_FEATURE_WORK_RECALL,
	MEMORY_FEATURES_HEADER,
} from "@vaultwire/protocol";
import { afterEach } from "vitest";

/** Fixture service origin. Tests replace it with the fake server origin. */
export const ORIGIN = "https://vault.example.test";
/** Fixture vault epoch, 32 lowercase hex digits. */
export const EPOCH = "e".repeat(32);
/** Fixture project ID, 32 lowercase hex digits. */
export const PROJECT_ID = "a".repeat(32);
/** Fixture remote that normalizes to `github.com/example/repo`. */
export const REMOTE = "git@github.com:example/repo.git";
/** First fixture memory ID, a canonical UUIDv7. */
export const MEMORY_A = "0193b2c4-1a2b-7abc-8def-0123456789aa";
/** Second fixture memory ID, a canonical UUIDv7. */
export const MEMORY_B = "0193b2c4-1a2b-7abc-8def-0123456789bb";
/** ETag of the first fixture memory. */
export const ETAG_A = `"${EPOCH}.3"`;

/** Paths that each test removes after it ends, after the pending core work settles. */
const cleanup: string[] = [];

afterEach(async () => {
	await settlePendingFlush(5_000);
	for (const path of cleanup.splice(0))
		await rm(path, { recursive: true, force: true });
});

/** Make one empty temporary directory that the test removes at its end. */
export async function tempDir(): Promise<string> {
	const path = await mkdtemp(join(tmpdir(), "vw-memory-"));
	cleanup.push(path);
	return path;
}

/** Run one Git command in `cwd` and return its trimmed standard output. */
export function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Fixture",
			GIT_AUTHOR_EMAIL: "fixture@example.test",
			GIT_COMMITTER_NAME: "Fixture",
			GIT_COMMITTER_EMAIL: "fixture@example.test",
		},
	}).trim();
}

/**
 * Make one Git repository with one commit and an `origin` remote. Returns the checkout path and
 * the commit SHA. The commit identity comes from environment variables, never from Git config.
 */
export async function makeRepository(
	remote: string | null = REMOTE,
): Promise<{ path: string; commit: string }> {
	const path = await tempDir();
	git(path, "init", "-q", "-b", "main");
	if (remote !== null) git(path, "remote", "add", "origin", remote);
	git(path, "commit", "-q", "--allow-empty", "-m", "fixture");
	return { path, commit: git(path, "rev-parse", "HEAD") };
}

/** Write `files`, by relative path, in the checkout `path`, and let Git track them. */
export async function trackFiles(
	path: string,
	files: Readonly<Record<string, string>>,
): Promise<void> {
	for (const [name, text] of Object.entries(files)) {
		await mkdir(dirname(join(path, name)), { recursive: true });
		await writeFile(join(path, name), text);
	}
	git(path, "add", "--", ...Object.keys(files));
}

/** In-memory secret store that records every secret, for leak and lifecycle checks. */
export class FakeSecretStore implements SecretStore {
	/** Stored secrets by account. */
	readonly secrets = new Map<string, string>();
	/** Return the secret of `account`, or `undefined`. */
	async get(account: string): Promise<string | undefined> {
		return this.secrets.get(account);
	}
	/** Store `secret` for `account`. */
	async set(account: string, secret: string): Promise<void> {
		this.secrets.set(account, secret);
	}
	/** Delete the secret of `account` and return whether one existed. */
	async delete(account: string): Promise<boolean> {
		return this.secrets.delete(account);
	}
}

/** One request that the fake service saw: method, path, headers and parsed JSON or form body. */
export interface SeenRequest {
	/** HTTP method. */
	method: string;
	/** Path without the query. */
	path: string;
	/** Lowercase request headers. */
	headers: IncomingMessage["headers"];
	/** Parsed JSON body, form fields, or `undefined`. */
	body: unknown;
}

/** One fake response: status and JSON body, or a delay that never answers within the test. */
export type FakeReply =
	| {
			status: number;
			body?: unknown;
			delayMs?: number;
			headers?: Record<string, string>;
	  }
	| { hang: true };

/** Handler that answers one request of the fake service. */
export type FakeHandler = (request: SeenRequest) => FakeReply;

/** Read one request body and parse it as JSON or as a form. */
async function readBody(request: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	const text = Buffer.concat(chunks).toString("utf8");
	if (text === "") return undefined;
	if ((request.headers["content-type"] ?? "").includes("json"))
		return JSON.parse(text);
	return Object.fromEntries(new URLSearchParams(text));
}

/**
 * Start one fake memory service on loopback. Each route handler returns a reply. A route
 * without a handler returns 404. The test closes the server at its end.
 */
export async function startFakeService(
	routes: Record<string, FakeHandler>,
): Promise<{ origin: string; seen: SeenRequest[]; server: Server }> {
	const seen: SeenRequest[] = [];
	const server = createServer(async (request, response) => {
		const path = new URL(request.url ?? "/", "http://x").pathname;
		const body = await readBody(request);
		const entry: SeenRequest = {
			method: request.method ?? "GET",
			path,
			headers: request.headers,
			body,
		};
		seen.push(entry);
		const handler = routes[`${entry.method} ${path}`];
		const reply: FakeReply = handler ? handler(entry) : { status: 404 };
		if ("hang" in reply) return;
		/** Write the reply status and JSON body. */
		const send = () => {
			response.writeHead(reply.status, {
				"content-type": "application/json",
				...reply.headers,
			});
			response.end(reply.body === undefined ? "" : JSON.stringify(reply.body));
		};
		if (reply.delayMs) setTimeout(send, reply.delayMs);
		else send();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	cleanupServers.push(server);
	return { origin: `http://127.0.0.1:${port}`, seen, server };
}

/** Servers that each test closes after it ends. */
const cleanupServers: Server[] = [];

afterEach(async () => {
	for (const server of cleanupServers.splice(0)) {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

/** `reply` from a Worker that names the work recall feature. */
export function withWorkRecall(reply: FakeReply): FakeReply {
	return "hang" in reply
		? reply
		: {
				...reply,
				headers: { [MEMORY_FEATURES_HEADER]: MEMORY_FEATURE_WORK_RECALL },
			};
}

/** Successful handshake reply for the fixture project. */
export function handshakeReply(): FakeReply {
	return {
		status: 200,
		body: {
			epoch: EPOCH,
			project_id: PROJECT_ID,
			scope_label: "github.com/example/repo",
		},
	};
}

/** Successful recall reply with the given snippets. */
export function recallReply(
	snippets: Array<{ memory_id: string; condition: string; conclusion: string }>,
): FakeReply {
	return {
		status: 200,
		body: {
			epoch: EPOCH,
			coverage: "complete",
			semantic_coverage: "complete",
			snippets: snippets.map((snippet) => ({
				...snippet,
				scope: "project",
				scope_label: "github.com/example/repo",
				etag: ETAG_A,
			})),
		},
	};
}

/**
 * Build one runtime for tests: a temporary memory home, a fake secret store, a fixed clock
 * and the real `fetch`. A test overrides any field.
 */
export async function testRuntime(
	overrides: Partial<MemoryRuntime> = {},
): Promise<MemoryRuntime & { secrets: FakeSecretStore }> {
	const home = await tempDir();
	const secrets = new FakeSecretStore();
	let counter = 0;
	return {
		directories: { config: join(home, "config"), state: join(home, "state") },
		secrets,
		fetch: globalThis.fetch,
		now: () => Date.UTC(2026, 11, 13, 12),
		random: (size) => {
			counter += 1;
			return new Uint8Array(size).map(
				(_, index) => (counter * 31 + index) & 0xff,
			);
		},
		openBrowser: async () => {},
		...overrides,
	} as MemoryRuntime & { secrets: FakeSecretStore };
}

/**
 * Freeze the monotonic clock of `runtime` and return the hook start to pass as `startedAt`.
 * With it, the automatic recall deadline never elapses on the runtime clock, so a slow test
 * runner cannot turn a recall into an empty result. The per-request network timeouts still
 * apply. Use it in tests that check what a recall returns, not in tests of the deadline.
 */
export function freezeMonotonic(runtime: MemoryRuntime): number {
	const start = 0;
	runtime.monotonic = () => start;
	return start;
}

/**
 * Write the secrets of `runtime` to the file store of its memory home, and return the variables
 * that let a real process use that home. The home and its files go away at the test end.
 */
export async function processEnvironment(
	runtime: MemoryRuntime & { secrets: FakeSecretStore },
): Promise<Record<string, string>> {
	const files = new FileSecretStore(join(runtime.directories.state, "secrets"));
	for (const [account, secret] of runtime.secrets.secrets)
		await files.set(account, secret);
	return {
		VAULTWIRE_MEMORY_HOME: dirname(runtime.directories.config),
		VAULTWIRE_MEMORY_SECRET_STORE: "file",
	};
}

/** Access token that {@link enrolledService} issues. */
export const FIXTURE_ACCESS = "user1:grant1:access";
/** Refresh token that {@link enrolledService} issues. */
export const FIXTURE_REFRESH = "user1:grant1:refresh";

/**
 * Start a fake service with OAuth routes and the given memory routes, make one repository and
 * enroll it through the real flow. The default import route stages one item.
 */
export async function enrolledService(
	routes: Record<string, FakeHandler>,
	options: { expiresIn?: number } = {},
) {
	const { enroll } = await import("@memory-core/enroll");
	const service = await startFakeService({
		"POST /oauth/register": () => ({
			status: 201,
			body: { client_id: "client1" },
		}),
		"POST /oauth/token": () => ({
			status: 200,
			body: {
				access_token: FIXTURE_ACCESS,
				refresh_token: FIXTURE_REFRESH,
				token_type: "bearer",
				expires_in: options.expiresIn ?? 3600,
				scope: "memory:recall memory:capture",
			},
		}),
		"POST /memory/v1/handshake": () => handshakeReply(),
		"POST /memory/v1/import": () => ({
			status: 200,
			body: {
				result: "staged",
				item_id: MEMORY_A,
				expires_at: Date.now() + 1000,
				future: true,
			},
		}),
		...routes,
	});
	const repository = await makeRepository();
	const runtime = await testRuntime({
		openBrowser: async (url) => {
			const parsed = new URL(url);
			const redirect = new URL(parsed.searchParams.get("redirect_uri") ?? "");
			redirect.searchParams.set("code", "code1");
			redirect.searchParams.set(
				"state",
				parsed.searchParams.get("state") ?? "",
			);
			void fetch(redirect).catch(() => {});
		},
	});
	const result = await enroll(runtime, {
		cwd: repository.path,
		origin: service.origin,
		timeoutMs: 5_000,
	});
	if (result.status !== "enrolled") throw new Error(`enroll: ${result.reason}`);
	service.seen.length = 0;
	return { service, runtime, repository };
}
