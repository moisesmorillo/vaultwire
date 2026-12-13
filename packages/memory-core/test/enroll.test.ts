import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { enroll } from "@memory-core/enroll";
import {
	type FakeReply,
	handshakeReply,
	makeRepository,
	REMOTE,
	startFakeService,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Access token that the fake token endpoint issues. */
const ACCESS = "user1:grant1:access";
/** Refresh token that the fake token endpoint issues. */
const REFRESH = "user1:grant1:refresh";

/** Token reply with the given scope. */
function tokenReply(scope = "memory:recall memory:capture"): FakeReply {
	return {
		status: 200,
		body: {
			access_token: ACCESS,
			refresh_token: REFRESH,
			token_type: "bearer",
			expires_in: 3600,
			scope,
		},
	};
}

/** Read every file under `root` as text, for leak checks. */
async function readTree(root: string): Promise<string> {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const files = entries.filter((entry) => entry.isFile());
	const texts = await Promise.all(
		files.map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")),
	);
	return texts.join("\n");
}

/**
 * Start a fake authorization server and a runtime whose browser approves at once. The browser
 * checks the authorization request and calls the loopback redirect with a code and the state.
 */
async function setup(options: {
	scope?: string;
	handshake?: FakeReply;
	state?: string;
	forgedFirst?: boolean;
}) {
	let issued = 0;
	const service = await startFakeService({
		"POST /oauth/register": () => ({
			status: 201,
			body: { client_id: "client1" },
		}),
		"POST /oauth/token": (request) => {
			const body = request.body as Record<string, string>;
			if (body.token !== undefined) return { status: 200 };
			issued += 1;
			const reply = tokenReply(options.scope);
			if (issued === 1 || !("body" in reply)) return reply;
			const tokens = reply.body as Record<string, unknown>;
			return {
				...reply,
				body: {
					...tokens,
					access_token: `${ACCESS}${issued}`,
					refresh_token: `${REFRESH}${issued}`,
				},
			};
		},
		"POST /memory/v1/handshake": () => options.handshake ?? handshakeReply(),
	});
	const authorizeUrls: URL[] = [];
	const runtime = await testRuntime({
		openBrowser: async (url) => {
			const parsed = new URL(url);
			authorizeUrls.push(parsed);
			const redirect = new URL(parsed.searchParams.get("redirect_uri") ?? "");
			redirect.searchParams.set("code", "code1");
			if (options.forgedFirst) {
				const forged = new URL(redirect);
				forged.searchParams.set("state", "forged");
				forged.searchParams.set("code", "stolen");
				await fetch(forged).catch(() => {});
			}
			redirect.searchParams.set(
				"state",
				options.state ?? parsed.searchParams.get("state") ?? "",
			);
			void fetch(redirect).catch(() => {});
		},
	});
	return { service, runtime, authorizeUrls };
}

describe("enroll", () => {
	it("registers, asks for the adapter role with the pinned remote, and stores the grant in the secret store", async () => {
		const { path } = await makeRepository();
		const { service, runtime, authorizeUrls } = await setup({});
		const result = await enroll(runtime, {
			cwd: path,
			origin: service.origin,
			timeoutMs: 5_000,
		});
		expect(result).toMatchObject({
			status: "enrolled",
			scope_label: "github.com/example/repo",
		});
		const authorize = authorizeUrls[0] as URL;
		expect(authorize).toBeDefined();
		expect(`${authorize.origin}${authorize.pathname}`).toBe(
			`${service.origin}/authorize`,
		);
		expect(authorize?.searchParams.get("resource")).toBe(
			`${service.origin}/memory`,
		);
		expect(authorize?.searchParams.get("scope")).toBe(
			"memory:recall memory:capture",
		);
		expect(authorize?.searchParams.get("vaultwire_remote")).toBe(REMOTE);
		expect(authorize?.searchParams.get("code_challenge_method")).toBe("S256");
		expect(authorize?.searchParams.get("response_type")).toBe("code");
		const redirect = new URL(authorize.searchParams.get("redirect_uri") ?? "");
		expect(redirect.hostname).toBe("127.0.0.1");

		const register = service.seen.find(
			(request) => request.path === "/oauth/register",
		);
		expect(register?.body).toMatchObject({
			redirect_uris: [redirect.toString()],
			token_endpoint_auth_method: "none",
		});
		const exchange = service.seen.find(
			(request) => request.path === "/oauth/token",
		);
		expect(exchange?.body).toMatchObject({
			grant_type: "authorization_code",
			code: "code1",
			client_id: "client1",
			resource: `${service.origin}/memory`,
			redirect_uri: redirect.toString(),
		});
		expect(
			(exchange?.body as Record<string, string> | undefined)?.code_verifier,
		).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
		const handshake = service.seen.find(
			(request) => request.path === "/memory/v1/handshake",
		);
		expect(handshake?.headers.authorization).toBe(`Bearer ${ACCESS}`);
		expect((handshake?.body as { remote: string } | undefined)?.remote).toBe(
			REMOTE,
		);

		expect([...runtime.secrets.secrets.values()].join()).toContain(REFRESH);
		const onDisk = await readTree(runtime.directories.config).catch(() => "");
		const state = await readTree(runtime.directories.state).catch(() => "");
		expect(onDisk + state).not.toContain(ACCESS);
		expect(onDisk + state).not.toContain(REFRESH);
	});

	it("refuses a repository without a bindable remote before any request", async () => {
		const { path } = await makeRepository(null);
		const { service, runtime } = await setup({});
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: service.origin,
				timeoutMs: 1_000,
			}),
		).toEqual({ status: "refused", reason: "no_origin" });
		expect(service.seen).toHaveLength(0);
	});

	it("refuses a grant with another scope set and keeps nothing", async () => {
		const { path } = await makeRepository();
		const { service, runtime } = await setup({ scope: "memory:recall" });
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: service.origin,
				timeoutMs: 5_000,
			}),
		).toEqual({ status: "refused", reason: "scope_mismatch" });
		expect(runtime.secrets.secrets.size).toBe(0);
	});

	it("refuses a callback with the wrong state", async () => {
		const { path } = await makeRepository();
		const { service, runtime } = await setup({ state: "forged" });
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: service.origin,
				timeoutMs: 1_000,
			}),
		).toEqual({ status: "refused", reason: "authorization_failed" });
		expect(
			service.seen.some((request) => request.path === "/oauth/token"),
		).toBe(false);
	});

	it("ignores a callback with a wrong state and waits for the right one", async () => {
		const { path } = await makeRepository();
		const { service, runtime } = await setup({ forgedFirst: true });
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: service.origin,
				timeoutMs: 5_000,
			}),
		).toMatchObject({ status: "enrolled" });
		const exchanges = service.seen.filter(
			(request) =>
				(request.body as Record<string, string> | undefined)?.grant_type ===
				"authorization_code",
		);
		expect(
			exchanges.map((request) => (request.body as { code: string }).code),
		).toEqual(["code1"]);
	});

	it("revokes the replaced grant when the repository enrolls again", async () => {
		const { path } = await makeRepository();
		const { service, runtime } = await setup({});
		await enroll(runtime, {
			cwd: path,
			origin: service.origin,
			timeoutMs: 5_000,
		});
		service.seen.length = 0;
		const again = await enroll(runtime, {
			cwd: path,
			origin: service.origin,
			timeoutMs: 5_000,
		});
		expect(again).toMatchObject({
			status: "enrolled",
			previous_grant: "revoked",
		});
		const revocation = service.seen.find(
			(request) =>
				(request.body as Record<string, string> | undefined)?.token !==
				undefined,
		);
		expect(revocation?.body).toEqual({
			token: REFRESH,
			token_type_hint: "refresh_token",
			client_id: "client1",
		});
		expect(runtime.secrets.secrets.size).toBe(1);
		expect([...runtime.secrets.secrets.values()].join()).toContain(
			`${REFRESH}2`,
		);
	});

	it("revokes the new grant and reports it when the secret store fails", async () => {
		const { path } = await makeRepository();
		const { service, runtime } = await setup({});
		runtime.secrets.set = async () => {
			throw new Error("keychain locked");
		};
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: service.origin,
				timeoutMs: 5_000,
			}),
		).toEqual({
			status: "refused",
			reason: "token_store_failed",
			new_grant: "revoked",
		});
		const revocation = service.seen.find(
			(request) =>
				(request.body as Record<string, string> | undefined)?.token !==
				undefined,
		);
		expect((revocation?.body as { token?: string } | undefined)?.token).toBe(
			REFRESH,
		);
		const bindings = await readFile(
			join(runtime.directories.config, "bindings.json"),
			"utf8",
		).catch(() => "");
		expect(bindings).toBe("");
	});

	it("removes the grant when the handshake refuses it", async () => {
		const { path } = await makeRepository();
		const { service, runtime } = await setup({
			handshake: {
				status: 403,
				body: { error: "binding_mismatch", message: "No." },
			},
		});
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: service.origin,
				timeoutMs: 5_000,
			}),
		).toEqual({ status: "refused", reason: "binding_mismatch" });
		expect(runtime.secrets.secrets.size).toBe(0);
	});

	it("needs an HTTPS origin, except on loopback", async () => {
		const { path } = await makeRepository();
		const runtime = await testRuntime();
		expect(
			await enroll(runtime, {
				cwd: path,
				origin: "http://vault.example.test",
				timeoutMs: 1_000,
			}),
		).toEqual({ status: "refused", reason: "origin_invalid" });
	});
});
