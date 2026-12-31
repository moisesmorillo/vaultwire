import { env } from "cloudflare:test";
import { MEMORY_MAX_PROJECTS } from "@worker/application/memory";
import type { Env } from "@worker/env";
import {
	applyOwnerAction,
	approveMemoryConsent,
	call,
	epochOf,
	handshake,
	type IssuedTokens,
	issueMemoryToken,
	issueVaultToken,
	MEMORY_RESOURCE,
	mcp,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	openConsent,
	ownerAssertion,
	projectIdOf,
	readOwnerMemory,
	refreshMemory,
	registerClient,
	SESSION,
	sendOwnerMemoryAction,
	VAULT_ROUTES,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Isolated memory environment of this suite, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

describe("memory protected resource", () => {
	it("publishes its own RFC 9728 metadata with memory scopes only", async () => {
		const bindings = memoryEnv();
		const response = await call(
			bindings,
			"/.well-known/oauth-protected-resource/memory",
		);
		expect(response.status).toBe(200);
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata.resource).toBe(MEMORY_RESOURCE);
		expect(metadata.authorization_servers).toEqual([ORIGIN]);
		expect(metadata.scopes_supported).toEqual([
			"memory:recall",
			"memory:capture",
		]);
		const challenge = await call(bindings, "/memory/v1/handshake", {
			method: "POST",
		});
		expect(challenge.status).toBe(401);
		expect(challenge.headers.get("www-authenticate")).toContain(
			'scope="memory:recall memory:capture"',
		);
	});

	it("adds only the memory and owner console scopes and resources to authorization-server metadata", async () => {
		const on = (await (
			await call(memoryEnv(), "/.well-known/oauth-authorization-server")
		).json()) as Record<string, unknown>;
		const off = (await (
			await call(memoryEnv(false), "/.well-known/oauth-authorization-server")
		).json()) as Record<string, unknown>;
		expect({
			...on,
			scopes_supported: null,
			protected_resources: null,
		}).toEqual({ ...off, scopes_supported: null, protected_resources: null });
		expect(on.protected_resources).toEqual([
			...(off.protected_resources as string[]),
			MEMORY_RESOURCE,
			`${ORIGIN}/console`,
		]);
		expect(on.scopes_supported).toEqual([
			...(off.scopes_supported as string[]),
			"memory:recall",
			"memory:capture",
			"memory:import",
			"owner:memory",
		]);
	});

	it("keeps vault resource metadata and the vault MCP tool list unchanged", async () => {
		const on = memoryEnv();
		const off = { ...on, MEMORY_ENABLED: undefined };
		for (const path of [
			"/.well-known/oauth-protected-resource",
			"/.well-known/oauth-protected-resource/mcp",
		])
			expect(await (await call(on, path)).json()).toEqual(
				await (await call(off, path)).json(),
			);
		const token = await issueVaultToken(
			on,
			await registerClient(on),
			`${ORIGIN}/mcp`,
		);
		const listOn = await (
			await mcp(on, "/mcp", token.access_token, "tools/list")
		).json();
		const listOff = await (
			await mcp(off, "/mcp", token.access_token, "tools/list")
		).json();
		expect(listOn).toEqual(listOff);
	});

	it("is absent when memory is disabled", async () => {
		const bindings = memoryEnv(false);
		expect(
			(await call(bindings, "/.well-known/oauth-protected-resource/memory"))
				.status,
		).toBe(404);
		expect(
			(
				await call(bindings, "/memory/v1/handshake", {
					method: "POST",
					headers: { authorization: "Bearer x" },
				})
			).status,
		).toBe(404);
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "memory:recall",
				resource: MEMORY_RESOURCE,
				remote: "git@github.com:org/repo.git",
			},
		);
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain('name="handle"');
	});
});

describe("memory issuance matrix", () => {
	it.each([
		["memory:capture"],
		["memory:recall memory:import"],
		["memory:capture memory:import"],
		["memory:recall memory:capture memory:import"],
		["memory:recall vault:read"],
	])("refuses %s at authorization", async (scope) => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{ scope, resource: MEMORY_RESOURCE, remote: "git@github.com:o/r.git" },
		);
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain('name="handle"');
	});

	it("shows the role and remote, and never shows vault:read on memory consent", async () => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "memory:recall memory:capture",
				resource: MEMORY_RESOURCE,
				remote: "https://ci:s3cr3t@github.com/Org/Repo.git",
			},
		);
		expect(consent.response.status).toBe(200);
		expect(consent.html).toContain("github.com/Org/Repo");
		expect(consent.html).toContain("memory:capture");
		expect(consent.html).not.toContain("vault:read");
		expect(consent.html).not.toContain("s3cr3t");
	});

	it("refuses an unknown host remote without an approve button", async () => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "memory:recall",
				resource: MEMORY_RESOURCE,
				remote: "https://gitlab..com/org/repo.git",
			},
		);
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toMatch(/<button\b/);
		expect(consent.html).not.toMatch(/<form\b/);
		expect(consent.html).not.toContain('name="handle"');
	});

	it("drops memory scopes from vault consent without refusing it", async () => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "vault:read memory:recall memory:capture",
				resource: `${ORIGIN}/mcp`,
			},
		);
		expect(consent.response.status).toBe(200);
		expect(consent.html).toContain("vault:read");
		expect(consent.html).not.toContain("memory:");
	});

	it("gives each role exactly its own operations", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const recall = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		expect(recall.scope).toBe("memory:recall");
		const recallHandshake = await handshake(bindings, recall.access_token, {
			remote,
			session: SESSION,
		});
		expect(recallHandshake.status).toBe(200);
		const bound = (await recallHandshake.json()) as {
			project_id: string;
			scope_label: string;
			epoch: string;
		};
		expect(bound.scope_label).toBe("github.com/org/repo");
		expect(bound.epoch).toBe(await epochOf(bindings));

		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote,
				project: bound.project_id,
			},
		);
		expect(
			(
				await handshake(bindings, adapter.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		const adapterMcp = await mcp(
			bindings,
			"/memory/mcp",
			adapter.access_token,
			"tools/list",
		);
		expect(adapterMcp.status).toBe(403);
		expect(await adapterMcp.json()).toEqual({
			error: "forbidden_scope",
			message: expect.any(String),
		});
		expect(
			(await mcp(bindings, "/memory/mcp", recall.access_token, "tools/list"))
				.status,
		).toBe(200);

		const importer = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:import" },
		);
		const importerHandshake = await handshake(bindings, importer.access_token, {
			remote,
			session: SESSION,
		});
		expect(importerHandshake.status).toBe(403);
		expect(((await importerHandshake.json()) as { error: string }).error).toBe(
			"forbidden_scope",
		);
	});
});

describe("memory credential separation", () => {
	it("refuses a memory token on every /v1 route and every vault MCP tool", async () => {
		const bindings = memoryEnv();
		const memory = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote: "git@github.com:org/repo.git",
				project: "new",
			},
		);
		for (const [method, path] of VAULT_ROUTES) {
			const response = await call(bindings, path, {
				method,
				headers: { authorization: `Bearer ${memory.access_token}` },
			});
			expect([path, response.status]).toEqual([path, 401]);
			await response.body?.cancel();
		}
		const vault = await issueVaultToken(
			bindings,
			await registerClient(bindings),
			`${ORIGIN}/mcp`,
		);
		const tools = (
			(await (
				await mcp(bindings, "/mcp", vault.access_token, "tools/list")
			).json()) as { result: { tools: Array<{ name: string }> } }
		).result.tools;
		expect(tools.length).toBeGreaterThan(0);
		for (const tool of tools) {
			const response = await mcp(
				bindings,
				"/mcp",
				memory.access_token,
				"tools/call",
				{ name: tool.name, arguments: {} },
			);
			expect([tool.name, response.status]).toEqual([tool.name, 401]);
			await response.body?.cancel();
		}
	});

	it("refuses vault tokens on every memory route", async () => {
		const bindings = memoryEnv();
		for (const resource of [ORIGIN, `${ORIGIN}/mcp`]) {
			const vault = await issueVaultToken(
				bindings,
				await registerClient(bindings),
				resource,
			);
			expect(
				(
					await handshake(bindings, vault.access_token, {
						remote: "git@github.com:org/repo.git",
						session: SESSION,
					})
				).status,
			).toBe(401);
			expect(
				(await mcp(bindings, "/memory/mcp", vault.access_token, "tools/list"))
					.status,
			).toBe(401);
		}
	});

	it("keeps the memory resource across refresh and refuses another resource", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const remote = "git@github.com:org/repo.git";
		const memory = await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		for (const resource of [ORIGIN, `${ORIGIN}/mcp`]) {
			const refused = await call(bindings, "/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: clientId,
					refresh_token: memory.refresh_token,
					resource,
				}),
			});
			expect(refused.status).toBe(400);
			expect(((await refused.json()) as { error: string }).error).toBe(
				"invalid_target",
			);
		}
		const refreshed = await call(bindings, "/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: clientId,
				refresh_token: memory.refresh_token,
				resource: MEMORY_RESOURCE,
			}),
		});
		expect(refreshed.status).toBe(200);
		const next = (await refreshed.json()) as IssuedTokens;
		expect(
			(
				await handshake(bindings, next.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
	});

	it("revokes one machine while another machine of the project keeps access", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const firstClient = await registerClient(bindings);
		const first = await issueMemoryToken(bindings, firstClient, {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const project = (
			(await (
				await handshake(bindings, first.access_token, {
					remote,
					session: SESSION,
				})
			).json()) as { project_id: string }
		).project_id;
		const second = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project },
		);
		const vault = bindings.VAULTS.get(
			bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
		);
		expect(
			await vault.revokeClient("synthetic-owner", firstClient),
		).not.toBeNull();
		expect(
			(
				await handshake(bindings, first.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(401);
		expect(
			(
				await handshake(bindings, second.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		expect(
			(await mcp(bindings, "/memory/mcp", first.access_token, "tools/list"))
				.status,
		).toBe(401);
		expect(
			(await mcp(bindings, "/memory/mcp", second.access_token, "tools/list"))
				.status,
		).toBe(200);
	});

	it("refuses a malformed project choice at consent without a server error", async () => {
		const bindings = memoryEnv();
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: "git@github.com:org/repo.git",
				project: "not-a-project",
			}),
		).rejects.toThrow("consent failed 400");
	});
});

describe("memory project binding", () => {
	it("binds SSH and HTTPS spellings of one repository to one project", async () => {
		const bindings = memoryEnv();
		const ssh = "git@github.com:Org/Repo.git";
		const https = "https://github.com/org/repo";
		const first = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: ssh,
				project: "new",
			},
		);
		const bound = (await (
			await handshake(bindings, first.access_token, {
				remote: ssh,
				session: SESSION,
			})
		).json()) as { project_id: string; scope_label: string };
		expect(bound.scope_label).toBe("github.com/Org/Repo");
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{ scope: "memory:recall", resource: MEMORY_RESOURCE, remote: https },
		);
		expect(consent.html).toContain(bound.project_id);
		const second = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote: https, project: bound.project_id },
		);
		expect(
			await (
				await handshake(bindings, second.access_token, {
					remote: https,
					session: SESSION,
				})
			).json(),
		).toMatchObject({
			project_id: bound.project_id,
			scope_label: "github.com/Org/Repo",
		});
	});

	it("refuses a new project for a remote that already has an active alias", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote,
				project: "new",
			}),
		).rejects.toThrow(/consent failed 400/);
	});

	it.each(["git@github.com:org/renamed.git", "git@forge.example:org/repo.git"])(
		"approves %s as an alias and keeps the project and display folder",
		async (renamed) => {
			const bindings = memoryEnv();
			const old = "git@github.com:org/repo.git";
			const first = await issueMemoryToken(
				bindings,
				await registerClient(bindings),
				{
					scope: "memory:recall",
					remote: old,
					project: "new",
				},
			);
			const { project_id } = (await (
				await handshake(bindings, first.access_token, {
					remote: old,
					session: SESSION,
				})
			).json()) as { project_id: string };
			const moved = await issueMemoryToken(
				bindings,
				await registerClient(bindings),
				{
					scope: "memory:recall",
					remote: renamed,
					project: project_id,
				},
			);
			expect(
				await (
					await handshake(bindings, moved.access_token, {
						remote: renamed,
						session: SESSION,
					})
				).json(),
			).toMatchObject({ project_id, scope_label: "github.com/org/repo" });
		},
	);

	it("fails closed on a changed remote and denies another project without details", async () => {
		const bindings = memoryEnv();
		const a = "git@github.com:org/alpha.git";
		const b = "git@github.com:org/beta.git";
		const tokenA = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: a,
				project: "new",
			},
		);
		const tokenB = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: b,
				project: "new",
			},
		);
		const projectB = (
			(await (
				await handshake(bindings, tokenB.access_token, {
					remote: b,
					session: SESSION,
				})
			).json()) as { project_id: string }
		).project_id;
		const denied = await handshake(bindings, tokenA.access_token, {
			remote: b,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		const body = await denied.text();
		expect(JSON.parse(body)).toEqual({
			error: "binding_mismatch",
			message: expect.any(String),
		});
		expect(body).not.toContain(projectB);
		expect(body).not.toContain("beta");
	});

	it("refuses malformed handshakes and a folder path field", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const invalid = await handshake(bindings, token.access_token, {
			remote: "/Users/owner/repo",
			session: SESSION,
		});
		expect(invalid.status).toBe(422);
		expect(((await invalid.json()) as { error: string }).error).toBe(
			"remote_invalid",
		);
		const withPath = await handshake(bindings, token.access_token, {
			remote,
			session: SESSION,
			path: "/Users/owner/repo",
		});
		expect(withPath.status).toBe(400);
		expect(((await withPath.json()) as { error: string }).error).toBe(
			"invalid_request",
		);
	});

	it("enrolls a third project and refuses only the project beyond the vault limit", async () => {
		const bindings = memoryEnv();
		const client = await registerClient(bindings);
		/** Each remote needs a distinct project, not an alias. */
		const enroll = (number: number) =>
			issueMemoryToken(bindings, client, {
				scope: "memory:recall",
				remote: `git@github.com:org/repo-${number}.git`,
				project: "new",
			});
		await enroll(1);
		await enroll(2);
		await enroll(3);
		for (let n = 4; n <= MEMORY_MAX_PROJECTS; n++) await enroll(n);
		await expect(enroll(MEMORY_MAX_PROJECTS + 1)).rejects.toThrow(
			/consent failed 400: .*project_limit/,
		);
	});

	it("suffixes the display folder with the full ID after a withdrawn alias", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		expect(
			await applyOwnerAction(bindings, {
				action: "withdraw_alias",
				remote_key: "github.com/org/repo",
			}),
		).toBe(true);
		const next = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const bound = (await (
			await handshake(bindings, next.access_token, { remote, session: SESSION })
		).json()) as { project_id: string; scope_label: string };
		expect(bound.scope_label).toBe(`github.com/org/repo-${bound.project_id}`);
	});

	it("disables a suspended project for every grant", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, token.access_token, {
				remote,
				session: SESSION,
			})
		).json()) as { project_id: string };
		expect(
			await applyOwnerAction(bindings, {
				action: "set_project_state",
				project_id,
				state: "suspended",
			}),
		).toBe(true);
		const denied = await handshake(bindings, token.access_token, {
			remote,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe("unbound");
	});
});

describe("owner memory page", () => {
	it("lists projects and aliases escaped, and needs Access", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, token.access_token, {
				remote,
				session: SESSION,
			})
		).json()) as { project_id: string };
		expect((await call(bindings, "/owner/memory")).status).toBe(401);
		expect((await call(bindings, "/owner/api/v1/memory")).status).toBe(401);
		const page = await readOwnerMemory(bindings, await ownerAssertion());
		expect(page.response.status).toBe(200);
		expect(page.response.headers.get("cache-control")).toBe(
			"no-store, no-transform",
		);
		expect(page.view?.state.projects).toEqual([
			expect.objectContaining({
				project_id,
				display_path: "github.com/org/repo",
			}),
		]);
	});

	it("withdraws an alias and suspends and resumes a project through the owner API", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, token.access_token, {
				remote,
				session: SESSION,
			})
		).json()) as { project_id: string };
		const suspended = await sendOwnerMemoryAction(bindings, {
			action: "set_project_state",
			project_id: project_id,
			state: "suspended",
		});
		expect(suspended.status).toBe(200);
		expect(
			(
				await handshake(bindings, token.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(403);
		expect(
			(
				await sendOwnerMemoryAction(bindings, {
					action: "set_project_state",
					project_id: project_id,
					state: "active",
				})
			).status,
		).toBe(200);
		expect(
			(
				await handshake(bindings, token.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		expect(
			(
				await sendOwnerMemoryAction(bindings, {
					action: "withdraw_alias",
					remote_key: "github.com/org/repo",
				})
			).status,
		).toBe(200);
		const denied = await handshake(bindings, token.access_token, {
			remote,
			session: SESSION,
		});
		expect(((await denied.json()) as { error: string }).error).toBe(
			"binding_mismatch",
		);
	});

	it("refuses a change without a valid CSRF value", async () => {
		const bindings = memoryEnv();
		const assertion = await ownerAssertion();
		const state = await call(bindings, "/owner/api/v1/csrf", {
			method: "POST",
			headers: { origin: ORIGIN, "Cf-Access-Jwt-Assertion": assertion },
		});
		const response = await call(bindings, "/owner/api/v1/memory/actions", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: ORIGIN,
				cookie: state.headers.get("set-cookie")?.split(";")[0] ?? "",
				"x-vaultwire-csrf": crypto.randomUUID(),
				"Cf-Access-Jwt-Assertion": assertion,
			},
			body: JSON.stringify({
				action: {
					action: "withdraw_alias",
					remote_key: "github.com/org/repo",
					expected_owner_revision: 0,
				},
				confirm_zero: false,
			}),
		});
		expect(response.status).toBe(403);
		expect(((await response.json()) as { code: string }).code).toBe(
			"csrf_rejected",
		);
	});

	it("has no form route", async () => {
		const bindings = memoryEnv();
		const response = await call(bindings, "/owner/memory/aliases/withdraw", {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				origin: ORIGIN,
				"Cf-Access-Jwt-Assertion": await ownerAssertion(),
			},
			body: new URLSearchParams({ remote_key: "github.com/org/repo" }),
		});
		expect(response.status).toBe(404);
	});

	it("refuses an alias key that is not a normalized remote", async () => {
		const bindings = memoryEnv();
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const response = await sendOwnerMemoryAction(bindings, {
			action: "withdraw_alias",
			remote_key: "x".repeat(600),
		});
		expect(response.status).toBe(400);
	});

	it("is absent when memory is disabled", async () => {
		const bindings = memoryEnv(false);
		const assertion = await ownerAssertion();
		const page = await readOwnerMemory(bindings, assertion);
		expect(page.response.status).toBe(404);
		// The page URL of the console is absent too.
		expect(
			(
				await call(bindings, "/owner/memory", {
					headers: { "Cf-Access-Jwt-Assertion": assertion },
				})
			).status,
		).toBe(404);
	});
});

describe("memory binding durability", () => {
	it("refuses a grant from before a withdrawal after the alias is approved again", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const old = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const project = await projectIdOf(bindings, "github.com/org/repo");
		expect(
			await applyOwnerAction(bindings, {
				action: "withdraw_alias",
				remote_key: "github.com/org/repo",
			}),
		).toBe(true);
		const renewed = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project },
		);
		const denied = await handshake(bindings, old.access_token, {
			remote,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe(
			"binding_mismatch",
		);
		expect(
			(
				await handshake(bindings, renewed.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		const third = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project },
		);
		for (const token of [renewed, third])
			expect(
				(
					await handshake(bindings, token.access_token, {
						remote,
						session: SESSION,
					})
				).status,
			).toBe(200);
	});

	it("links the client grant and the memory grant together or not at all", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const vault = vaultOf(bindings);
		const fence = await vault.beginClientConsent(
			"synthetic-owner",
			clientId,
			"Synthetic memory client",
			null,
		);
		expect(
			await vault.registerMemoryClientGrant(
				{
					owner_subject: "synthetic-owner",
					client_id: clientId,
					grant_id: "grant-without-enrollment",
					generation: fence.generation,
					consent_id: fence.consent_id,
				},
				"recall",
			),
		).toBe(false);
		expect(
			await vault.hasRegisteredGrant(clientId, "grant-without-enrollment"),
		).toBe(false);
	});

	it("refuses a capture-only refresh with invalid_scope and keeps the grant", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const adapter = await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall memory:capture",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const narrowed = await refreshMemory(
			bindings,
			clientId,
			adapter.refresh_token,
			"memory:capture",
		);
		expect(narrowed.status).toBe(400);
		expect(((await narrowed.json()) as { error: string }).error).toBe(
			"invalid_scope",
		);
		expect(
			(await refreshMemory(bindings, clientId, adapter.refresh_token)).status,
		).toBe(200);
	});

	it("narrows an adapter grant to recall on refresh", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const remote = "git@github.com:org/repo.git";
		const adapter = await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall memory:capture",
			remote,
			project: "new",
		});
		const narrowed = await refreshMemory(
			bindings,
			clientId,
			adapter.refresh_token,
			"memory:recall",
		);
		expect(narrowed.status).toBe(200);
		const recall = (await narrowed.json()) as IssuedTokens & { scope: string };
		expect(recall.scope).toBe("memory:recall");
		expect(
			(
				await handshake(bindings, recall.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		expect(
			(await mcp(bindings, "/memory/mcp", recall.access_token, "tools/list"))
				.status,
		).toBe(200);
	});

	it("keeps a withdrawal generation after the project of a rebound alias is deleted", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const key = "github.com/org/repo";
		const old = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const first = await projectIdOf(bindings, key);
		expect(
			await applyOwnerAction(bindings, {
				action: "withdraw_alias",
				remote_key: key,
			}),
		).toBe(true);
		const reboundClient = await registerClient(bindings);
		await issueMemoryToken(bindings, reboundClient, {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const second = await projectIdOf(bindings, `${key}-`, true);
		await vaultOf(bindings).revokeClient("synthetic-owner", reboundClient);
		expect(
			(
				await sendOwnerMemoryAction(bindings, {
					action: "delete_project",
					project_id: second,
				})
			).status,
		).toBe(200);
		const renewed = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project: first },
		);
		const denied = await handshake(bindings, old.access_token, {
			remote,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe(
			"binding_mismatch",
		);
		expect(
			(
				await handshake(bindings, renewed.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
	});
});

describe("owner memory project cleanup", () => {
	it("deletes a project of an abandoned consent and frees its slot", async () => {
		const bindings = memoryEnv();
		const client = await registerClient(bindings);
		for (let n = 1; n <= MEMORY_MAX_PROJECTS; n++)
			await approveMemoryConsent(bindings, client, {
				scope: "memory:recall",
				remote: `git@github.com:org/repo-${n}.git`,
				project: "new",
			});
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: "git@github.com:org/c.git",
				project: "new",
			}),
		).rejects.toThrow(
			"consent failed 400: Memory binding refused: project_limit",
		);
		const abandoned = await projectIdOf(bindings, "github.com/org/repo-1");
		expect(
			(
				await sendOwnerMemoryAction(bindings, {
					action: "delete_project",
					project_id: abandoned,
				})
			).status,
		).toBe(200);
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/c.git",
			project: "new",
		});
	});

	it("refuses to delete a project with a live grant", async () => {
		const bindings = memoryEnv();
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const project = await projectIdOf(bindings, "github.com/org/repo");
		expect(
			(
				await sendOwnerMemoryAction(bindings, {
					action: "delete_project",
					project_id: project,
				})
			).status,
		).toBe(409);
	});

	it("counts only live grants on the owner page", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const before = await readOwnerMemory(bindings, await ownerAssertion());
		expect(before.view?.state.projects).toEqual([
			expect.objectContaining({ state: "active", grants: 1 }),
		]);
		await vaultOf(bindings).revokeClient("synthetic-owner", clientId);
		const after = await readOwnerMemory(bindings, await ownerAssertion());
		expect(after.view?.state.projects).toEqual([
			expect.objectContaining({ state: "active", grants: 0 }),
		]);
	});
});
