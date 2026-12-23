import { env, runInDurableObject } from "cloudflare:test";
import type { MemoryOwnerState } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	approveMemoryConsent,
	call,
	handshake,
	issueMemoryToken,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	openOwnerMemory,
	ownerAssertion,
	postOwnerMemory,
	projectIdOf,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { createOwnerHandler } from "@worker/transport/owner";
import type { OwnerMemoryPageGateway } from "@worker/transport/owner-memory";
import { renderMemoryPage } from "@worker/transport/owner-pages/memory";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Synthetic remote of the enrolled project. */
const REMOTE = "git@github.com:org/repo.git";

/** Isolated memory environment, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

/** Owner state of the test Vault. Throws when the read is refused. */
async function stateOf(bindings: Env): Promise<MemoryOwnerState> {
	const state = await vaultOf(bindings).readMemoryOwnerState("synthetic-owner");
	if (!state) throw new Error("owner state refused");
	return state;
}

/** Issue one adapter token for {@link REMOTE}, bound to a new project. */
async function enroll(bindings: Env): Promise<string> {
	const token = await issueMemoryToken(
		bindings,
		await registerClient(bindings),
		{ scope: "memory:recall memory:capture", remote: REMOTE, project: "new" },
	);
	return token.access_token;
}

/** Approve a project without a live grant and return its ID. */
async function idleProject(bindings: Env): Promise<string> {
	await approveMemoryConsent(bindings, await registerClient(bindings), {
		scope: "memory:recall",
		remote: REMOTE,
		project: "new",
	});
	return projectIdOf(bindings, "github.com/org/repo");
}

/** Run SQL in the test Vault. */
async function sql(
	bindings: Env,
	statement: string,
	...values: SqlStorageValue[]
) {
	return runInDurableObject(vaultOf(bindings), (_instance, durable) =>
		durable.storage.sql.exec(statement, ...values).toArray(),
	);
}

/** Seed one open conflict record and return its ID. */
async function seedConflict(
	bindings: Env,
	projectId: string,
	path: string,
	number = 1,
): Promise<string> {
	const id = `01890000-0000-7000-8000-${String(number).padStart(12, "0")}`;
	await sql(
		bindings,
		"INSERT INTO memory_conflicts VALUES (?, ?, ?, 'open', 'client', ?, 1000, NULL)",
		id,
		projectId,
		path,
		`key-${number}`,
	);
	return id;
}

/** Seed one live text file without a publication. */
async function seedFile(bindings: Env, path: string): Promise<void> {
	await sql(
		bindings,
		"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, deleted, updated_at, origin) VALUES (?, ?, 1, 1, ?, 1, 'text', 'x', 0, 1, 'test')",
		path,
		path.toLowerCase(),
		"0".repeat(64),
	);
}

/** Body of the owner memory page. */
async function page(bindings: Env): Promise<string> {
	const opened = await openOwnerMemory(bindings, await ownerAssertion());
	expect(opened.response.status).toBe(200);
	return opened.html;
}

describe("owner memory page content", () => {
	it("shows every working control and no control for record deletion or promotion", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const html = await page(bindings);
		for (const action of [
			"/owner/memory/aliases/withdraw",
			"/owner/memory/grants/controls",
			"/owner/memory/grants/revoke",
			"/owner/memory/budget",
		])
			expect(html).toContain(`action="${action}"`);
		for (const heading of [
			"Projects",
			"Enrolled machines",
			"Semantic recall",
			"Issues",
			"Conflicts",
			"Quarantine",
		])
			expect(html).toContain(`<h2>${heading}</h2>`);
		expect(html).toContain("Default budget");
		expect(html).toContain('name="daily_recalls" value="1000"');
		expect(html).toContain('name="monthly_recalls" value="25000"');
		expect(html).toContain("2500 held in reserve");
		expect(html).toContain("No open memory issues.");
		expect(html).toContain("No open conflicts.");
		expect(html).toContain("No files in quarantine.");
		expect(html).not.toMatch(/promot|records\/deletions/i);
		expect(html).not.toContain("<script");
		const forms = html.split("<form").length - 1;
		expect(html.split('name="csrf"').length - 1).toBe(forms);
		expect(html.split('name="expected_owner_revision"').length - 1).toBe(forms);
	});

	it("shows issues, conflicts and quarantine files, and escapes stored text", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const project = (await stateOf(bindings)).projects[0]?.project_id ?? "";
		const hostile = `<script>alert("x")</script>'&`;
		const escaped =
			"&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&#39;&amp;";
		await sql(
			bindings,
			"UPDATE client_generations SET name = ?",
			`client ${hostile}`,
		);
		await sql(
			bindings,
			"INSERT INTO memory_issues (issue_id, kind, scope, subject, state, created_at, resolved_at) VALUES ('i1', 'invalid', NULL, ?, 'open', 1, NULL), ('i2', 'capacity', ?, ?, 'open', 2, NULL)",
			`issue ${hostile}`,
			project,
			`${project}:conflicts`,
		);
		await seedConflict(bindings, project, `conflict ${hostile}`);
		await seedFile(
			bindings,
			`Agents/Memory/_pilot/quarantine/file ${hostile}.md`,
		);
		await seedFile(bindings, "Agents/Memory/_pilot/quarantine0.md");
		const html = await page(bindings);
		for (const label of ["client", "issue", "conflict", "file"])
			expect(html).toContain(`${label} ${escaped}`);
		expect(html).not.toContain("<script");
		expect(html).not.toContain("quarantine0.md");
		expect(html).toContain(
			"Replacements stopped for github.com/org/repo: the project has too many open conflicts.",
		);
		expect(html).toContain("Both versions stay in the vault.");
	});

	it("bounds the quarantine list and says that more files exist", async () => {
		const bindings = memoryEnv();
		for (let n = 100; n < 165; n += 1)
			await seedFile(bindings, `Agents/Memory/_pilot/quarantine/${n}.md`);
		const html = await page(bindings);
		expect(html).toContain("quarantine/163.md");
		expect(html).not.toContain("quarantine/164.md");
		expect(html).toContain("More files exist.");
	});

	it("escapes hostile text in every stored field of the page", () => {
		const hostile = `"><script>alert('x')</script>&`;
		const escaped =
			"&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;";
		const id = "0".repeat(32);
		const project: MemoryOwnerState["projects"][number] = {
			project_id: id,
			display_path: "",
			state: "active",
			grants: 0,
			aliases: [],
		};
		/** Render the page with changed owner state. */
		const render = (state: Partial<MemoryOwnerState>) =>
			renderMemoryPage({
				csrf: "csrf",
				view: {
					state: {
						owner_revision: 0,
						projects: [],
						grants: [],
						budget: { daily_recalls: 1, monthly_recalls: 1 },
						...state,
					},
					imports: {},
					issues: { issues: [], budget_use: null },
					budgetSource: "default",
					conflicts: [],
					quarantine: { paths: [], more: false },
				},
			});
		const projects = render({
			projects: [
				{
					...project,
					display_path: `path ${hostile}`,
					aliases: [
						{
							remote_key: `key ${hostile}`,
							display: `alias ${hostile}`,
							state: "active",
						},
					],
				},
			],
		});
		const grant = {
			grant_id: `grant ${hostile}`,
			client_id: `client ${hostile}`,
			client_name: `name ${hostile}`,
			role: "adapter",
			project_id: id,
			created_at: 1,
			last_used_at: null,
			capture_enabled: true,
			recall_enabled: true,
		} as const;
		const machines = render({
			projects: [{ ...project, display_path: `cell ${hostile}` }],
			grants: [grant],
		});
		const orphan = render({ grants: [{ ...grant, project_id: hostile }] });
		expect(projects).toContain(
			`<span class="client-name">path ${escaped}</span>`,
		);
		expect(projects).toContain(`<li>alias ${escaped} `);
		expect(projects).toContain(`name="remote_key" value="key ${escaped}"`);
		expect(machines).toContain(`name="grant_id" value="grant ${escaped}"`);
		expect(machines).toContain(
			`<span class="client-id">client ${escaped}</span>`,
		);
		expect(machines).toContain(`<td>cell ${escaped}</td>`);
		expect(orphan).toContain(`<td>${escaped}</td>`);
		for (const html of [projects, machines, orphan])
			expect(html).not.toContain("<script");
	});

	it("serves the page only on the service origin", async () => {
		const bindings = memoryEnv();
		const headers = { "Cf-Access-Jwt-Assertion": await ownerAssertion() };
		const path = "/owner/memory";
		expect(
			(await call(bindings, path, { headers }, "https://other.test")).status,
		).toBe(404);
		// The Worker entry refuses the other host first, so this handler runs alone.
		const readMemoryAdminView = vi.fn(async () => null);
		const handler = createOwnerHandler(
			() => {
				throw new Error("the registry must not run");
			},
			undefined,
			undefined,
			undefined,
			() => ({ readMemoryAdminView }) as unknown as OwnerMemoryPageGateway,
		);
		const response = await handler.fetch?.(
			new Request(`https://other.test${path}`, { headers }) as Request<
				unknown,
				IncomingRequestCfProperties
			>,
			bindings,
			{} as ExecutionContext,
		);
		expect(response?.status).toBe(404);
		expect(readMemoryAdminView).not.toHaveBeenCalled();
	});

	it("links the page from the owner navigation only when memory is on", async () => {
		for (const enabled of [true, false]) {
			const response = await call(memoryEnv(enabled), "/owner/clients", {
				headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
			});
			expect((await response.text()).includes('href="/owner/memory"')).toBe(
				enabled,
			);
		}
		expect(await page(memoryEnv())).toContain(
			'<a href="/owner/memory" aria-current="page">Memory</a>',
		);
	});
});

/** One form route with its valid fields for an enrolled vault. */
async function formRoutes(
	bindings: Env,
): Promise<Array<[string, Record<string, string>]>> {
	const { projects, grants } = await stateOf(bindings);
	const project = projects[0]?.project_id ?? "";
	const grant = grants[0]?.grant_id ?? "";
	const conflict = await seedConflict(bindings, project, "conflict.md");
	return [
		["/budget", { daily_recalls: "5", monthly_recalls: "50" }],
		["/conflicts/resolve", { conflict_id: conflict }],
		[
			"/grants/controls",
			{ grant_id: grant, capture_enabled: "false", recall_enabled: "true" },
		],
		[`/projects/${project}/state`, { project_state: "suspended" }],
		["/aliases/withdraw", { remote_key: "github.com/org/repo" }],
		["/grants/revoke", { grant_id: grant }],
		[`/projects/${project}/delete`, {}],
	];
}

/** One form that the page rendered: its route and its decoded fields. */
interface RenderedForm {
	/** Form route. */
	action: string;
	/** Submitted values by field name. A browser omits an unchecked box, and so does this map. */
	fields: Record<string, string>;
}

/**
 * Return the form number `index` with the route `action` after the first `marker` of the page.
 * Throws when the page has no such form.
 */
function formAfter(
	html: string,
	marker: string,
	action: string,
	index = 0,
): RenderedForm {
	const start = html.indexOf(marker);
	if (start < 0) throw new Error(`page has no ${marker}`);
	const form = [
		...html
			.slice(start)
			.matchAll(/<form[^>]* action="([^"]+)"[^>]*>(.*?)<\/form>/gs),
	].filter((match) => match[1] === action)[index];
	if (!form) throw new Error(`page has no form ${action}`);
	const fields: Record<string, string> = {};
	for (const [input] of (form[2] ?? "").matchAll(/<input[^>]*>/g)) {
		const name = input.match(/ name="([^"]*)"/)?.[1];
		if (name && !input.includes('type="checkbox"'))
			fields[name] = input.match(/ value="([^"]*)"/)?.[1] ?? "";
	}
	return { action, fields };
}

/**
 * Open the page, pick one rendered form with {@link formAfter} and submit it as a browser does.
 * `typed` replaces the values that the owner types.
 */
async function submitRendered(
	bindings: Env,
	marker: string,
	action: string,
	index = 0,
	typed: Record<string, string> = {},
): Promise<void> {
	const assertion = await ownerAssertion();
	const opened = await openOwnerMemory(bindings, assertion);
	const form = formAfter(opened.html, marker, action, index);
	const response = await call(bindings, form.action, {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			origin: ORIGIN,
			cookie: opened.cookie,
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: new URLSearchParams({ ...form.fields, ...typed }),
	});
	expect([action, response.status]).toEqual([action, 303]);
}

describe("owner memory page rendered forms", () => {
	it("turns each switch of one machine off and on, and changes no other switch", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		const second = await registerClient(bindings);
		await issueMemoryToken(bindings, second, {
			scope: "memory:recall memory:capture",
			remote: REMOTE,
			project: projectId,
		});
		/** Switch values of both machines, the second client first. */
		const switches = async () => {
			const { grants } = await stateOf(bindings);
			return [
				...grants.filter((grant) => grant.client_id === second),
				...grants.filter((grant) => grant.client_id !== second),
			].map((grant) => [grant.capture_enabled, grant.recall_enabled]);
		};
		const action = "/owner/memory/grants/controls";
		for (const [index, expected] of [
			[0, [false, true]],
			[1, [false, false]],
			[0, [true, false]],
			[1, [true, true]],
		] as const) {
			await submitRendered(bindings, second, action, index);
			expect(await switches()).toEqual([expected, [true, true]]);
		}
	});

	it("suspends, resumes and deletes the project of the row", async () => {
		const bindings = memoryEnv();
		const first = await idleProject(bindings);
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/two.git",
			project: "new",
		});
		const second = await projectIdOf(bindings, "github.com/org/two");
		/** State of each project by ID. */
		const states = async () =>
			Object.fromEntries(
				(await stateOf(bindings)).projects.map((project) => [
					project.project_id,
					project.state,
				]),
			);
		for (const id of [first, second]) {
			const route = `/owner/memory/projects/${id}`;
			await submitRendered(bindings, id, `${route}/state`);
			expect(await states()).toEqual({
				[first]: "active",
				[second]: "active",
				[id]: "suspended",
			});
			await submitRendered(bindings, id, `${route}/state`);
			expect(await states()).toEqual({ [first]: "active", [second]: "active" });
		}
		await submitRendered(
			bindings,
			second,
			`/owner/memory/projects/${second}/delete`,
		);
		expect(await states()).toEqual({ [first]: "active" });
	});

	it("withdraws the alias of the item", async () => {
		const bindings = memoryEnv();
		const project = await idleProject(bindings);
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/two.git",
			project,
		});
		const { projects } = await stateOf(bindings);
		const aliases = projects[0]?.aliases ?? [];
		expect(aliases).toHaveLength(2);
		const last = aliases[1];
		if (!last) throw new Error("second alias is missing");
		await submitRendered(
			bindings,
			`<li>${last.display} `,
			"/owner/memory/aliases/withdraw",
		);
		expect(
			(await stateOf(bindings)).projects[0]?.aliases
				.filter((alias) => alias.state === "active")
				.map((alias) => alias.remote_key),
		).toEqual([aliases[0]?.remote_key]);
	});

	it("resolves the conflict of the item", async () => {
		const bindings = memoryEnv();
		const project = await idleProject(bindings);
		await seedConflict(bindings, project, "first.md", 1);
		await seedConflict(bindings, project, "second.md", 2);
		await submitRendered(
			bindings,
			"first.md",
			"/owner/memory/conflicts/resolve",
		);
		expect(
			await sql(
				bindings,
				"SELECT path FROM memory_conflicts WHERE state = 'open'",
			),
		).toEqual([{ path: "second.md" }]);
	});

	it("revokes the machine of the row and runs the provider cleanup", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const second = await registerClient(bindings);
		await issueMemoryToken(bindings, second, {
			scope: "memory:recall",
			remote: REMOTE,
			project: await projectIdOf(bindings, "github.com/org/repo"),
		});
		const { grants } = await stateOf(bindings);
		const target = grants.find((grant) => grant.client_id === second);
		const kept = grants.find((grant) => grant.client_id !== second);
		if (!target || !kept) throw new Error("test grants are missing");
		/** Provider grant and token keys that name `grantId`. */
		const providerKeys = async (grantId: string) =>
			(await bindings.OAUTH_KV?.list())?.keys.filter((key) =>
				key.name.includes(grantId),
			) ?? [];
		expect(await providerKeys(target.grant_id)).not.toEqual([]);
		await submitRendered(bindings, second, "/owner/memory/grants/revoke");
		expect(
			(await stateOf(bindings)).grants.map((grant) => grant.grant_id),
		).toEqual([kept.grant_id]);
		expect(await providerKeys(target.grant_id)).toEqual([]);
		expect(await providerKeys(kept.grant_id)).not.toEqual([]);
		expect(
			await sql(
				bindings,
				"SELECT cleanup_pending FROM client_grants WHERE grant_id = ?",
				target.grant_id,
			),
		).toEqual([{ cleanup_pending: 0 }]);
	});

	it("saves the typed budget in the matching periods", async () => {
		const bindings = memoryEnv();
		const route = "/owner/memory/budget";
		await submitRendered(bindings, "Semantic recall", route);
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 1_000,
			monthly_recalls: 25_000,
		});
		await submitRendered(bindings, "Semantic recall", route, 0, {
			daily_recalls: "7",
			monthly_recalls: "70",
		});
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 7,
			monthly_recalls: 70,
		});
	});
});

describe("owner memory page forms", () => {
	it("applies each form once at the observed owner revision", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		for (const [route, fields] of await formRoutes(bindings)) {
			const before = (await stateOf(bindings)).owner_revision;
			const response = await postOwnerMemory(
				bindings,
				`/owner/memory${route}`,
				fields,
			);
			expect([route, response.status]).toEqual([route, 303]);
			expect(response.headers.get("location")).toBe(`${ORIGIN}/owner/memory`);
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect((await stateOf(bindings)).owner_revision).toBe(before + 1);
		}
		expect((await stateOf(bindings)).projects).toEqual([]);
	});

	it("refuses a stale or missing revision and shows the current state", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const routes = await formRoutes(bindings);
		const before = await stateOf(bindings);
		for (const [route, fields] of routes)
			for (const [revision, status, message] of [
				[
					String(before.owner_revision - 1),
					412,
					"The memory state changed. Review it and try again.",
				],
				["", 400, "The form is not valid."],
				["1e1", 400, "The form is not valid."],
			] as const) {
				const response = await postOwnerMemory(
					bindings,
					`/owner/memory${route}`,
					{ ...fields, expected_owner_revision: revision },
				);
				expect([route, response.status]).toEqual([route, status]);
				const html = await response.text();
				expect(html).toContain(message);
				expect(html).toContain(
					`name="expected_owner_revision" value="${before.owner_revision}"`,
				);
				expect(response.headers.get("cache-control")).toBe("no-store");
			}
		expect(await stateOf(bindings)).toEqual(before);
	});

	it("refuses another origin, no Access assertion and a used CSRF value", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const routes = await formRoutes(bindings);
		const before = await stateOf(bindings);
		const assertion = await ownerAssertion();
		for (const [route, fields] of routes) {
			const opened = await openOwnerMemory(bindings, assertion);
			/** Post the form with changed headers and the CSRF value `csrf`. */
			const post = (headers: Record<string, string>, csrf = opened.csrf) =>
				call(bindings, `/owner/memory${route}`, {
					method: "POST",
					redirect: "manual",
					headers: {
						"content-type": "application/x-www-form-urlencoded",
						origin: ORIGIN,
						cookie: opened.cookie,
						"Cf-Access-Jwt-Assertion": assertion,
						...headers,
					},
					body: new URLSearchParams({
						csrf,
						expected_owner_revision: "999",
						...fields,
					}),
				});
			expect((await post({ origin: "https://evil.test" })).status).toBe(403);
			expect((await post({ "Cf-Access-Jwt-Assertion": "" })).status).toBe(401);
			expect((await post({}, crypto.randomUUID())).status).toBe(403);
			expect((await post({})).status).toBe(412);
			expect((await post({})).status).toBe(403);
		}
		expect(await stateOf(bindings)).toEqual(before);
	});

	it("changes one kill switch and keeps the other", async () => {
		const bindings = memoryEnv();
		const token = await enroll(bindings);
		const grant = (await stateOf(bindings)).grants[0]?.grant_id ?? "";
		const path = "/owner/memory/grants/controls";
		await postOwnerMemory(bindings, path, {
			grant_id: grant,
			capture_enabled: "false",
			recall_enabled: "true",
		});
		expect((await stateOf(bindings)).grants[0]).toMatchObject({
			capture_enabled: false,
			recall_enabled: true,
		});
		const body = { remote: REMOTE, session: SESSION };
		expect((await handshake(bindings, token, body)).status).toBe(200);
		await postOwnerMemory(bindings, path, {
			grant_id: grant,
			capture_enabled: "true",
			recall_enabled: "false",
		});
		const refused = await handshake(bindings, token, body);
		expect(await refused.json()).toMatchObject({ error: "grant_disabled" });
		const invalid = await postOwnerMemory(bindings, path, {
			grant_id: grant,
			capture_enabled: "yes",
			recall_enabled: "true",
		});
		expect(invalid.status).toBe(400);
	});

	it("keeps a revocation when the provider cleanup fails", async () => {
		const bindings = memoryEnv();
		const token = await enroll(bindings);
		const grant = (await stateOf(bindings)).grants[0]?.grant_id ?? "";
		const kv = bindings.OAUTH_KV;
		if (!kv) throw new Error("test KV is missing");
		const failing = new Proxy(kv, {
			/** Make every KV `delete` throw. Other members pass through. */
			get(target, property) {
				if (property === "delete")
					return async () => {
						throw new Error("synthetic KV failure");
					};
				const value = Reflect.get(target, property);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const response = await postOwnerMemory(
			{ ...bindings, OAUTH_KV: failing },
			"/owner/memory/grants/revoke",
			{ grant_id: grant },
		);
		expect(response.status).toBe(303);
		expect((await stateOf(bindings)).grants).toEqual([]);
		expect(
			await sql(
				bindings,
				"SELECT cleanup_pending FROM client_grants WHERE grant_id = ?",
				grant,
			),
		).toEqual([{ cleanup_pending: 1 }]);
		expect(
			(await handshake(bindings, token, { remote: REMOTE, session: SESSION }))
				.status,
		).toBe(401);
	});

	it("sets a budget, and needs a confirmation for a new zero", async () => {
		const bindings = memoryEnv();
		const zero = { daily_recalls: "0", monthly_recalls: "0" };
		const refused = await postOwnerMemory(
			bindings,
			"/owner/memory/budget",
			zero,
		);
		expect(refused.status).toBe(400);
		expect(await refused.text()).toContain("Confirm the zero budget");
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 1_000,
			monthly_recalls: 25_000,
		});
		const saved = await postOwnerMemory(bindings, "/owner/memory/budget", {
			...zero,
			confirm_zero: "on",
		});
		expect(saved.status).toBe(303);
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 0,
			monthly_recalls: 0,
		});
		const html = await page(bindings);
		expect(html).toContain("Budget set by the owner");
		expect(html).toContain("Semantic recall is off");
	});

	it("needs the confirmation for a zero daily value, but not when recall is already off", async () => {
		const bindings = memoryEnv();
		const daily = { daily_recalls: "0", monthly_recalls: "50" };
		const route = "/owner/memory/budget";
		expect((await postOwnerMemory(bindings, route, daily)).status).toBe(400);
		expect((await stateOf(bindings)).owner_revision).toBe(0);
		const confirmed = await postOwnerMemory(bindings, route, {
			...daily,
			confirm_zero: "on",
		});
		expect(confirmed.status).toBe(303);
		const zero = { daily_recalls: "0", monthly_recalls: "0" };
		expect((await postOwnerMemory(bindings, route, zero)).status).toBe(303);
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 0,
			monthly_recalls: 0,
		});
	});

	it.each([
		["5", "4"],
		["1.5", "10"],
		["-1", "10"],
		["", "10"],
		["1", "1000001"],
	])("refuses the budget %s and %s", async (daily, monthly) => {
		const bindings = memoryEnv();
		const response = await postOwnerMemory(bindings, "/owner/memory/budget", {
			daily_recalls: daily,
			monthly_recalls: monthly,
		});
		expect(response.status).toBe(400);
		expect(await response.text()).toContain(
			"Write whole numbers from 0 through 1000000",
		);
		expect((await stateOf(bindings)).owner_revision).toBe(0);
	});

	it("names a target that is gone or busy", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const project = (await stateOf(bindings)).projects[0]?.project_id ?? "";
		for (const [route, fields, status, message] of [
			[
				`/projects/${project}/delete`,
				{},
				409,
				"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first.",
			],
			[
				"/grants/revoke",
				{ grant_id: "absent" },
				404,
				"The grant is no longer live.",
			],
			[
				"/conflicts/resolve",
				{ conflict_id: "01890000-0000-7000-8000-000000000009" },
				404,
				"The conflict is no longer open.",
			],
		] as const) {
			const response = await postOwnerMemory(
				bindings,
				`/owner/memory${route}`,
				fields,
			);
			expect([route, response.status]).toEqual([route, status]);
			expect(await response.text()).toContain(message);
		}
	});
});

describe("memory conflict resolution", () => {
	it("keeps the note, and lets the owner delete the project after the last conflict", async () => {
		const bindings = memoryEnv();
		const project = await idleProject(bindings);
		const path =
			"Agents/Memory/_pilot/repos/github.com/org/repo/conflicts/a.md";
		await seedFile(bindings, path);
		const first = await seedConflict(bindings, project, path, 1);
		const second = await seedConflict(bindings, project, "b.md", 2);
		const files = await sql(bindings, "SELECT * FROM files");
		const remove = `/owner/memory/projects/${project}/delete`;
		for (const id of [first, second]) {
			expect((await postOwnerMemory(bindings, remove, {})).status).toBe(409);
			const resolved = await postOwnerMemory(
				bindings,
				"/owner/memory/conflicts/resolve",
				{ conflict_id: id },
			);
			expect(resolved.status).toBe(303);
		}
		expect(
			await sql(
				bindings,
				"SELECT COUNT(*) AS n FROM memory_conflicts WHERE state = 'resolved' AND resolved_at IS NOT NULL",
			),
		).toEqual([{ n: 2 }]);
		expect(await sql(bindings, "SELECT * FROM files")).toEqual(files);
		expect((await postOwnerMemory(bindings, remove, {})).status).toBe(303);
		expect((await stateOf(bindings)).projects).toEqual([]);
		expect(await sql(bindings, "SELECT * FROM memory_conflicts")).toEqual([]);
		expect(await sql(bindings, "SELECT * FROM files")).toEqual(files);
	});
});

describe("owner memory page repeated fields", () => {
	it("refuses a form that sends one field two times", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const before = await stateOf(bindings);
		const assertion = await ownerAssertion();
		const opened = await openOwnerMemory(bindings, assertion);
		const response = await call(bindings, "/owner/memory/aliases/withdraw", {
			method: "POST",
			redirect: "manual",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				origin: ORIGIN,
				cookie: opened.cookie,
				"Cf-Access-Jwt-Assertion": assertion,
			},
			body: new URLSearchParams([
				["csrf", opened.csrf],
				["expected_owner_revision", opened.revision],
				["remote_key", "github.com/org/repo"],
				["remote_key", "github.com/org/repo"],
			]),
		});
		expect(response.status).toBe(400);
		expect(await stateOf(bindings)).toEqual(before);
	});
});
