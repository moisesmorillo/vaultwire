import { env, runInDurableObject } from "cloudflare:test";
import { parseMemoryNote } from "@worker/application/memory-notes";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import {
	call,
	epochOf,
	issueMemoryToken,
	memoryEnv,
	ORIGIN,
	ownerAssertion,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	capture,
	enrollProject,
	openRecords,
	postRecords,
	recordForm,
	seedRecords,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import { expect, it } from "vitest";

/** A synthetic import with inert HTML and a URL. */
const fact = {
	condition: "When zebra builds fail",
	learning: "Run <b>zebra</b> at https://example.test",
};
/** Enroll an adapter and use real staging and Access forms in an isolated Vault. */
async function setup() {
	const b = memoryEnv(env);
	const { token, projectId, clientId } = await enrollProject(b);
	const epoch = await epochOf(b);
	const path = `/owner/memory/import?project=${projectId}`;
	const headers = { "Cf-Access-Jwt-Assertion": await ownerAssertion() };
	/** Send JSON as the selected adapter. */
	const send = (route: string, body: unknown, credential = token) =>
		call(b, `/memory/v1/${route}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${credential}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		});
	/** Stage a distinct learning and return its immutable ID. */
	async function stage(learning = fact.learning) {
		const reply = await send("import", {
			epoch,
			session: SESSION,
			item: {
				schema_version: 1,
				kind: "incident",
				...fact,
				learning,
				origin: "claude-code",
				scope_hint: "general",
			},
		});
		expect(reply.status).toBe(200);
		const body = await reply.json<{ result: string; item_id: string }>();
		expect(body.result).toBe("staged");
		return body.item_id;
	}
	/** Open the list or another owner page. */
	const open = (url = path) => call(b, url, { headers });
	/** Submit the rendered guard fields and the selected items with the same browser cookie. */
	async function submit(
		page: Response,
		items?: string[],
		general = false,
		origin: string = ORIGIN,
		controls: Record<string, string> = {},
	) {
		const html = await page.clone().text();
		const body = new URLSearchParams(controls);
		for (const [, name, value] of html.matchAll(
			/type="hidden" name="(csrf|project|epoch|binding|item)" value="([^"]*)"/g,
		))
			if (name && value && (name !== "item" || !items))
				body.append(name, value);
		for (const item of items ?? []) body.append("item", item);
		if (general) body.set("confirm_general", "on");
		return call(
			b,
			`/owner/memory/import/${body.has("binding") ? "publish" : "preview"}`,
			{
				method: "POST",
				redirect: "manual",
				headers: {
					...headers,
					origin,
					cookie: page.headers.get("set-cookie")?.split(";")[0] ?? "",
					"content-type": "application/x-www-form-urlencoded",
				},
				body,
			},
		);
	}
	/** Count rows after each confirmation or refusal. */
	const rows = (table = "memory_import_items") =>
		sql(b, `SELECT * FROM ${table}`);
	return {
		b,
		token,
		projectId,
		clientId,
		path,
		headers,
		open,
		submit,
		stage,
		send,
		rows,
	};
}
it.each(["capture", "stage"])(
	"allows %s of a retired pilot fact after upgrade",
	async (operation) => {
		const { b, token, stage, rows } = await setup();
		const first = await capture(b, token, fact);
		await runInDurableObject(vaultOf(b), (_instance, { storage }) => {
			const path = `Agents/Memory/_pilot/repos/github.com/org/repo/${first.memory_id}.md`;
			storage.sql.exec(
				"UPDATE files SET path=?, path_key=? WHERE path LIKE 'Agents/Memory/%'",
				path,
				path.toLowerCase(),
			);
			storage.sql.exec(
				"UPDATE memory_ledger SET path=?, state='retired'",
				path,
			);
			storage.sql.exec("DELETE FROM memory_registry");
			storage.sql.exec("UPDATE meta SET value='21' WHERE key='schema_version'");
			initializeVaultStorage(storage, crypto.randomUUID.bind(crypto), Date.now);
		});
		if (operation === "stage") {
			expect(await stage()).toEqual(expect.any(String));
		} else {
			const next = await capture(b, token, fact);
			expect(next.result).toBe("created");
			expect(await rows("memory_ledger")).toMatchObject([
				{
					path: `Agents/Memory/repos/github.com/org/repo/${next.memory_id}.md`,
				},
			]);
		}
	},
);

it("lists inert items, links only pending projects and publishes a parsed project note after preview", async () => {
	const { stage, clientId, open, path, submit, rows, b, projectId, send } =
		await setup();
	expect(await (await open("/owner/memory")).text()).not.toContain(
		"<h2>Import</h2>",
	);
	const first = await stage();
	const second = await stage("Another learning.");
	const home = await (await open("/owner/memory")).text();
	expect(home).toContain(path);
	expect(home).toContain("2 items");
	const page = await open();
	expect(page.status).toBe(200);
	expect(page.headers.get("cache-control")).toBe("no-store, no-transform");
	expect(page.headers.get("content-security-policy")).toContain(
		"script-src 'none'",
	);
	const html = await page.clone().text();
	for (const part of [
		clientId,
		"claude-code",
		"incident",
		"&lt;b&gt;zebra",
		"https://example.test",
		"Another learning.",
		first,
		second,
		'general" selected',
	])
		expect(html).toContain(part);
	expect(html).not.toMatch(/<script|<b>zebra|href="https:\/\/example.test/);
	const preview = await submit(page, [`${first}.project`]);
	expect(preview.status).toBe(200);
	expect(await preview.clone().text()).not.toContain("Another learning.");
	expect(await rows("files")).toHaveLength(0);
	expect(await rows()).toHaveLength(2);
	const done = await submit(preview);
	expect(done.status).toBe(303);
	const location = done.headers.get("location") ?? "";
	expect(location).toContain("published_project=1");
	expect(await (await open(location.slice(ORIGIN.length))).text()).toContain(
		"1 to the project",
	);
	expect(await rows()).toMatchObject([{ item_id: second }]);
	const files = await rows("files");
	expect(files).toMatchObject([
		{
			origin: "owner-console",
			path: expect.stringContaining("Agents/Memory/repos/github.com/org/repo/"),
		},
	]);
	const text = String(files[0]?.content);
	expect(parseMemoryNote(text).ok).toBe(true);
	expect(text).toContain("import:claude-code");
	expect(text).toContain("- Import from claude-code, approved by the owner.");
	expect((await openRecords(b, projectId)).html).toContain(fact.condition);
	expect(
		await (
			await send("recall", { session: SESSION, turn: 1, query: "zebra" })
		).json(),
	).toMatchObject({ snippets: [expect.anything()] });
	expect((await submit(preview)).status).toBe(412);
});
it("needs separate approval for general recall from a second project", async () => {
	const { b, stage, open, submit, send, rows } = await setup();
	const id = await stage();
	const other = await issueMemoryToken(b, await registerClient(b), {
		scope: "memory:recall memory:capture",
		remote: "git@github.com:org/second.git",
		project: "new",
	});
	const first = await submit(await open(), [`${id}.general`]);
	expect(await first.clone().text()).toContain('name="confirm_general"');
	expect((await submit(first)).status).toBe(400);
	expect(await rows("files")).toHaveLength(0);
	const preview = await submit(await open(), [`${id}.general`]);
	expect(
		(await submit(preview, undefined, true)).headers.get("location"),
	).toContain("published_general=1");
	expect(await rows("files")).toMatchObject([
		{ path: expect.stringContaining("Agents/Memory/general/") },
	]);
	expect(
		await (
			await send(
				"recall",
				{ session: SESSION, turn: 1, query: "zebra" },
				other.access_token,
			)
		).json(),
	).toMatchObject({ snippets: [expect.anything()] });
});
it("rejects changed destinations and expiry without disclosing text", async () => {
	const { b, open, stage, submit, rows } = await setup();
	const id = await stage();
	const items = [`${id}.project`];
	const changed = await submit(await submit(await open(), items), [
		`${id}.discard`,
	]);
	expect(changed.status).toBe(412);
	expect(await changed.text()).not.toContain("zebra");
	const preview = await submit(await open(), items);
	await sql(b, "UPDATE memory_import_items SET expires_at=1");
	expect((await submit(preview)).status).toBe(412);
	expect(await rows()).toHaveLength(1);
	expect(await rows("files")).toHaveLength(0);
});
it.each([false, true])(
	"rechecks a later capture and retirement (%s)",
	async (retire) => {
		const { b, open, stage, submit, rows, token, projectId } = await setup();
		const id = await stage();
		const preview = await submit(await open(), [`${id}.project`]);
		await capture(b, token, fact);
		if (retire) {
			const page = await openRecords(b, projectId);
			const confirm = await postRecords(
				b,
				"preview",
				recordForm(page.html, page.cookie),
			);
			expect(
				(
					await postRecords(
						b,
						"delete",
						recordForm(confirm.html, confirm.cookie),
					)
				).response.status,
			).toBe(303);
		}
		expect((await submit(preview)).headers.get("location")).toContain(
			retire ? "retired=1" : "duplicate=1",
		);
		expect(await rows("files")).toHaveLength(1);
		expect(await rows()).toHaveLength(0);
	},
);
it("discards without a file and enforces Access, origin, single use, project and switch checks", async () => {
	const { b, open, path, headers, stage, submit, rows } = await setup();
	const id = await stage();
	const items = [`${id}.discard`];
	expect((await call(b, path)).status).toBe(401);
	expect((await call(memoryEnv(env, false), path, { headers })).status).toBe(
		404,
	);
	expect(
		(await open(`/owner/memory/import?project=${"0".repeat(32)}`)).status,
	).toBe(404);
	const page = await open();
	expect((await submit(page, items, false, "https://other.test")).status).toBe(
		403,
	);
	const preview = await submit(page, items);
	expect((await submit(page, items)).status).toBe(403);
	await sql(b, "UPDATE memory_projects SET state='suspended'");
	expect((await submit(preview)).status).toBe(409);
	expect(await rows()).toHaveLength(1);
	await sql(b, "UPDATE memory_projects SET state='active'");
	expect(
		(await submit(await submit(await open(), items))).headers.get("location"),
	).toContain("discarded=1");
	expect(await rows()).toHaveLength(0);
	expect(await rows("files")).toHaveLength(0);
});
it("pairs checked items with their selects and rolls back a storage failure after both writes", async () => {
	const { stage, open, submit, b, rows } = await setup();
	const first = await stage();
	const second = await stage("Second learning.");
	const third = await stage("Unchecked learning.");
	const page = await open();
	const html = await page.clone().text();
	for (const id of [first, second, third]) {
		expect(html).toContain(`name="item" value="${id}.general"`);
		expect(html).toContain(`name="destination.${id}"`);
	}
	const preview = await submit(
		page,
		[`${first}.general`, `${second}.general`],
		false,
		ORIGIN,
		{
			[`destination.${first}`]: "project",
			[`destination.${second}`]: "general",
			[`destination.${third}`]: "discard",
		},
	);
	const review = await preview.clone().text();
	expect(review).toContain(`${first}.project`);
	expect(review).toContain(`${second}.general`);
	expect(review).not.toContain(third);
	await sql(
		b,
		`CREATE TRIGGER synthetic_failure BEFORE DELETE ON memory_import_items WHEN OLD.item_id = '${second}' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`,
	);
	const result = await submit(preview, undefined, true);
	expect(result.status).toBe(503);
	expect(await result.text()).not.toContain("zebra");
	expect(await rows()).toHaveLength(3);
	for (const table of [
		"files",
		"memory_ledger",
		"memory_registry",
		"memory_vector_state",
	])
		expect(await rows(table)).toHaveLength(0);
});
it("rolls back the first write when the second exceeds the active limit", async () => {
	const { b, projectId, open, stage, submit, rows } = await setup();
	await seedRecords(b, projectId, 127);
	const items = [
		`${await stage()}.project`,
		`${await stage("Another learning.")}.project`,
	];
	const result = await submit(await submit(await open(), items));
	expect(result.status).toBe(507);
	expect(await result.text()).toContain("active_entries");
	expect(await rows()).toHaveLength(2);
	expect(await rows("files")).toHaveLength(127);
	expect(await rows("memory_registry")).toHaveLength(127);
});
it("shows only the oldest 25 items and the pending count", async () => {
	const { stage, open } = await setup();
	for (let n = 0; n < 27; n++) await stage(`Learning ${n}.`);
	const html = await (await open()).text();
	expect(html.match(/type="checkbox"/g)).toHaveLength(25);
	expect(html).toContain("2 more");
	expect(html).toContain("Learning 0.");
	expect(html).not.toContain("Learning 26.");
});
