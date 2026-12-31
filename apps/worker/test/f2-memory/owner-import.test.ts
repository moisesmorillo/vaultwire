import { env, runInDurableObject } from "cloudflare:test";
import type {
	OwnerApiImportCounts,
	OwnerApiMemoryImport,
} from "@vaultwire/protocol";
import { parseMemoryNote } from "@worker/application/memory-notes";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import {
	call,
	epochOf,
	issueMemoryToken,
	memoryEnv,
	ownerAssertion,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	type ApiAnswer,
	capture,
	enrollProject,
	openOwnerState,
	openRecords,
	postOwnerApi,
	postRecords,
	seedRecords,
	selectionOf,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import { dropHistoryIndexes } from "@worker/test-fixtures/memory-schema";
import { expect, it } from "vitest";

/** A synthetic import with inert HTML and a URL. */
const fact = {
	condition: "When zebra builds fail",
	learning: "Run <b>zebra</b> at https://example.test",
};
/** Destination of one staged item in a selection. */
type Destination = "project" | "general" | "discard";

/** One import selection of the owner API, before or after the preview. */
interface ImportSelection {
	/** Project of the staged items. */
	project: string;
	/** Vault epoch that the list showed. */
	epoch: string;
	/** One destination for each selected item. */
	items: { id: string; destination: Destination }[];
	/** Digest of the preview. Only a publication carries it. */
	binding?: string;
	/** Separate approval of general memory. */
	confirm_general?: boolean;
}

/** Answer of an import preview. */
type PreviewAnswer = ApiAnswer<OwnerApiMemoryImport>;
/** Answer of an import publication. */
type PublishAnswer = ApiAnswer<{ counts: OwnerApiImportCounts }>;

/** Counts of a publication in which nothing happened. */
const NO_COUNTS: OwnerApiImportCounts = {
	published_project: 0,
	published_general: 0,
	duplicate: 0,
	retired: 0,
	discarded: 0,
};

/** Enroll an adapter and use real staging and the owner API in an isolated Vault. */
async function setup() {
	const b = memoryEnv(env);
	const { token, projectId, clientId } = await enrollProject(b);
	const epoch = await epochOf(b);
	const path = `/owner/api/v1/memory/import?project=${projectId}`;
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
	/** Read one owner URL. The default is the import list of the project. */
	const open = (url = path) => call(b, url, { headers });
	/** Read the import list of the project. It expects status 200. */
	async function list(): Promise<OwnerApiMemoryImport> {
		const response = await open();
		expect(response.status).toBe(200);
		return (await response.json()) as OwnerApiMemoryImport;
	}
	/** Build the selection that gives each ID its destination. */
	const select = (choices: Record<string, Destination>): ImportSelection => ({
		project: projectId,
		epoch: String(epoch),
		items: Object.entries(choices).map(([id, destination]) => ({
			id,
			destination,
		})),
	});
	/** Ask for the preview of a selection with a new CSRF state. */
	const preview = (
		selection: ImportSelection,
		requestHeaders: Record<string, string> = {},
	): Promise<PreviewAnswer> =>
		postOwnerApi(
			b,
			"/memory/import/preview",
			selection,
			undefined,
			requestHeaders,
		);
	/** Publish a selection with the digest of its preview and a new CSRF state. */
	const publish = (
		selection: ImportSelection,
		previewed: PreviewAnswer,
		general = false,
	): Promise<PublishAnswer> =>
		postOwnerApi(b, "/memory/import/publish", {
			...selection,
			binding: previewed.view?.binding,
			...(general ? { confirm_general: true } : {}),
		});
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
		list,
		select,
		preview,
		publish,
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
			storage.sql.exec("DROP TABLE measurement_hours");
			dropHistoryIndexes(storage);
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

it("lists items as inert data, counts only pending projects and publishes a parsed project note after preview", async () => {
	const s = await setup();
	const { stage, clientId, open, rows, b, projectId, send } = s;
	/** Pending import counts of the memory state. */
	const pending = async () =>
		(
			(await (await open("/owner/api/v1/memory")).json()) as {
				imports: Record<string, number>;
			}
		).imports;
	expect(await pending()).toEqual({});
	const first = await stage();
	const second = await stage("Another learning.");
	expect(await pending()).toEqual({ [projectId]: 2 });
	const page = await open();
	expect(page.status).toBe(200);
	expect(page.headers.get("cache-control")).toBe("no-store, no-transform");
	expect(page.headers.get("content-type")).toBe(
		"application/json; charset=utf-8",
	);
	expect(page.headers.get("x-content-type-options")).toBe("nosniff");
	const listed = (await page.json()) as OwnerApiMemoryImport;
	// The staged text is exact data. The console writes it as text nodes and makes no link.
	expect(listed.items).toEqual([
		expect.objectContaining({
			id: first,
			client: clientId,
			origin: "claude-code",
			kind: "incident",
			learning: "Run <b>zebra</b> at https://example.test",
			hint: "general",
		}),
		expect.objectContaining({ id: second, learning: "Another learning." }),
	]);
	// The console document of the same address holds no staged text.
	const documentText = await (
		await open(`/owner/memory/import?project=${projectId}`)
	).text();
	expect(documentText).not.toContain("zebra");
	expect(documentText).not.toContain("example.test");
	const selection = s.select({ [first]: "project" });
	const previewed = await s.preview(selection);
	expect(previewed.response.status).toBe(200);
	expect(previewed.text).not.toContain("Another learning.");
	expect(await rows("files")).toHaveLength(0);
	expect(await rows()).toHaveLength(2);
	const done = await s.publish(selection, previewed);
	expect(done.response.status).toBe(200);
	expect(done.view).toEqual({ counts: { ...NO_COUNTS, published_project: 1 } });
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
	expect((await openRecords(b, projectId)).text).toContain(fact.condition);
	expect(
		await (
			await send("recall", { session: SESSION, turn: 1, query: "zebra" })
		).json(),
	).toMatchObject({ snippets: [expect.anything()] });
	const again = await s.publish(selection, previewed);
	expect([again.response.status, again.code]).toEqual([412, "import_changed"]);
});
it("needs separate approval for general recall from a second project", async () => {
	const s = await setup();
	const { b, stage, send, rows } = s;
	const id = await stage();
	const other = await issueMemoryToken(b, await registerClient(b), {
		scope: "memory:recall memory:capture",
		remote: "git@github.com:org/second.git",
		project: "new",
	});
	const selection = s.select({ [id]: "general" });
	const first = await s.preview(selection);
	// The preview names the general destination, so the console asks for the approval.
	expect(first.view?.items[0]?.choice).toEqual({
		destination: "general",
		effect: "published_general",
	});
	const refused = await s.publish(selection, first);
	expect([refused.response.status, refused.code]).toEqual([
		400,
		"import_invalid",
	]);
	expect(await rows("files")).toHaveLength(0);
	const previewed = await s.preview(selection);
	expect((await s.publish(selection, previewed, true)).view).toEqual({
		counts: { ...NO_COUNTS, published_general: 1 },
	});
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
	const s = await setup();
	const { b, stage, rows } = s;
	const id = await stage();
	const selection = s.select({ [id]: "project" });
	const changed = await s.publish(
		s.select({ [id]: "discard" }),
		await s.preview(selection),
	);
	expect([changed.response.status, changed.code]).toEqual([
		412,
		"import_changed",
	]);
	expect(changed.text).not.toContain("zebra");
	const previewed = await s.preview(selection);
	await sql(b, "UPDATE memory_import_items SET expires_at=1");
	expect((await s.publish(selection, previewed)).response.status).toBe(412);
	expect(await rows()).toHaveLength(1);
	expect(await rows("files")).toHaveLength(0);
});
it.each([false, true])(
	"rechecks a later capture and retirement (%s)",
	async (retire) => {
		const s = await setup();
		const { b, stage, rows, token, projectId } = s;
		const id = await stage();
		const selection = s.select({ [id]: "project" });
		const previewed = await s.preview(selection);
		await capture(b, token, fact);
		if (retire) {
			const records = await openRecords(b, projectId);
			if (!records.view) throw new Error("The record list did not load");
			const confirm = await postRecords(
				b,
				"preview",
				selectionOf(records.view),
			);
			if (!confirm.view) throw new Error("The record preview has no body");
			expect(
				(await postRecords(b, "delete", selectionOf(confirm.view))).view,
			).toEqual({ deleted: 1 });
		}
		expect((await s.publish(selection, previewed)).view).toEqual({
			counts: { ...NO_COUNTS, [retire ? "retired" : "duplicate"]: 1 },
		});
		expect(await rows("files")).toHaveLength(1);
		expect(await rows()).toHaveLength(0);
	},
);
it("discards without a file and enforces Access, origin, single use, project and switch checks", async () => {
	const s = await setup();
	const { b, open, path, headers, stage, rows, projectId } = s;
	const id = await stage();
	const selection = s.select({ [id]: "discard" });
	for (const url of [path, `/owner/memory/import?project=${projectId}`]) {
		expect((await call(b, url)).status).toBe(401);
		expect((await call(memoryEnv(env, false), url, { headers })).status).toBe(
			404,
		);
	}
	expect(
		(await open(`/owner/api/v1/memory/import?project=${"0".repeat(32)}`))
			.status,
	).toBe(404);
	expect(
		(await s.preview(selection, { origin: "https://other.test" })).response
			.status,
	).toBe(403);
	// One CSRF state serves one change. The second use changes nothing.
	const state = await openOwnerState(b);
	const previewed = await postOwnerApi<OwnerApiMemoryImport>(
		b,
		"/memory/import/preview",
		selection,
		state,
	);
	expect(previewed.response.status).toBe(200);
	const reused = await postOwnerApi(
		b,
		"/memory/import/preview",
		selection,
		state,
	);
	expect([reused.response.status, reused.code]).toEqual([
		403,
		"import_form_used",
	]);
	await sql(b, "UPDATE memory_projects SET state='suspended'");
	const suspended = await s.publish(selection, previewed);
	expect([suspended.response.status, suspended.code]).toEqual([
		409,
		"import_suspended",
	]);
	expect(await rows()).toHaveLength(1);
	await sql(b, "UPDATE memory_projects SET state='active'");
	expect((await s.publish(selection, await s.preview(selection))).view).toEqual(
		{ counts: { ...NO_COUNTS, discarded: 1 } },
	);
	expect(await rows()).toHaveLength(0);
	expect(await rows("files")).toHaveLength(0);
});
it("previews only the selected items with their destinations and rolls back a storage failure after both writes", async () => {
	const s = await setup();
	const { stage, b, rows } = s;
	const first = await stage();
	const second = await stage("Second learning.");
	const third = await stage("Unchecked learning.");
	expect((await s.list()).items.map((item) => [item.id, item.hint])).toEqual([
		[first, "general"],
		[second, "general"],
		[third, "general"],
	]);
	const selection = s.select({ [first]: "project", [second]: "general" });
	const previewed = await s.preview(selection);
	expect(
		previewed.view?.items.map((item) => [item.id, item.choice?.destination]),
	).toEqual([
		[first, "project"],
		[second, "general"],
	]);
	expect(previewed.text).not.toContain(third);
	await sql(
		b,
		`CREATE TRIGGER synthetic_failure BEFORE DELETE ON memory_import_items WHEN OLD.item_id = '${second}' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`,
	);
	const result = await s.publish(selection, previewed, true);
	expect(result.response.status).toBe(503);
	expect(result.text).not.toContain("zebra");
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
	const s = await setup();
	const { b, projectId, stage, rows } = s;
	await seedRecords(b, projectId, 127);
	const selection = s.select({
		[await stage()]: "project",
		[await stage("Another learning.")]: "project",
	});
	const result = await s.publish(selection, await s.preview(selection));
	expect([result.response.status, result.code]).toEqual([
		507,
		"import_capacity",
	]);
	expect(JSON.parse(result.text)).toMatchObject({ limit: "active_entries" });
	expect(await rows()).toHaveLength(2);
	expect(await rows("files")).toHaveLength(127);
	expect(await rows("memory_registry")).toHaveLength(127);
});
it("gives only the oldest 25 items and the pending count", async () => {
	const s = await setup();
	for (let n = 0; n < 27; n++) await s.stage(`Learning ${n}.`);
	const listed = await s.list();
	expect(listed.items).toHaveLength(25);
	expect(listed.more).toBe(2);
	expect(listed.items[0]?.learning).toBe("Learning 0.");
	expect(listed.items.map((item) => item.learning)).not.toContain(
		"Learning 26.",
	);
});
