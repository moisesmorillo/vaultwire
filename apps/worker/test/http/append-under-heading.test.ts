import { env, runInDurableObject, SELF } from "cloudflare:test";
import { formatETag, TextReadResponseSchema } from "@vaultwire/protocol";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { clearTestVault } from "@worker/test-fixtures/admission";
import testWorker from "@worker/test-fixtures/http-worker";
import {
	seedLiveTextState,
	TEXT_FIXTURE_EPOCH,
} from "@worker/test-fixtures/text-files";
import { beforeEach, describe, expect, it } from "vitest";

/** Isolated route fixture path for the heading mutation cases. */
const path = "notes/heading-append.md";
/** Route URL with the operation suffix after the encoded file path. */
const url = `https://worker.invalid/v1/files/${path}:append-under-heading`;

/** Reset the isolated Worker vault before each route-level heading append case. */
describe("append under a heading HTTP mutation", () => {
	beforeEach(async () => {
		const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
		await runInDurableObject(stub, async (_instance, state) => {
			clearTestVault(state.storage);
			state.storage.sql.exec("PRAGMA foreign_keys = ON");
			initializeVaultStorage(
				state.storage,
				() => TEXT_FIXTURE_EPOCH,
				() => 10_000,
			);
		});
	});

	it("adds UTF-8 text to the first exact heading and publishes one revision", async () => {
		const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
		await runInDurableObject(stub, (_instance, state) =>
			seedLiveTextState(state.storage, {
				path,
				content:
					"# Main\r\n## Tasks\r\nfirst\r\n## Tasks\r\nsecond\r\n# Later\r\nend\r\n",
			}),
		);
		const response = await SELF.fetch(url, {
			method: "POST",
			headers: {
				"If-Match": formatETag(TEXT_FIXTURE_EPOCH, 1),
				"Idempotency-Key": "heading-append-key-01",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ heading: "Tasks", text: "追加" }),
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("ETag")).toBe(
			formatETag(TEXT_FIXTURE_EPOCH, 2),
		);
		await response.json();
		const updated = await SELF.fetch(
			`https://worker.invalid/v1/files/${path}`,
			{
				headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
			},
		);
		expect(TextReadResponseSchema.parse(await updated.json()).content).toBe(
			"# Main\r\n## Tasks\r\nfirst\r\n追加\r\n## Tasks\r\nsecond\r\n# Later\r\nend\r\n",
		);
		const published = await runInDurableObject(stub, (_instance, state) => ({
			revisions: state.storage.sql
				.exec("SELECT rev FROM revisions WHERE path = ? ORDER BY rev", path)
				.toArray(),
			changes: state.storage.sql
				.exec("SELECT op, rev FROM changes WHERE path = ? ORDER BY seq", path)
				.toArray(),
		}));
		expect(published.revisions).toEqual([{ rev: 1 }, { rev: 2 }]);
		expect(published.changes).toHaveLength(2);
		expect(published.changes[1]).toMatchObject({ op: "put", rev: 2 });
	});

	it("retries once without a leading heading marker like the MCP tool", async () => {
		await seed(path, "# Tasks\nbody\n");
		const response = await submit("## Tasks", "added");
		expect(response.status).toBe(200);
		const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
		const rows = await runInDurableObject(stub, (_instance, state) =>
			state.storage.sql
				.exec("SELECT content FROM revisions WHERE path = ? ORDER BY rev", path)
				.toArray(),
		);
		expect(rows.at(-1)).toEqual({ content: "# Tasks\nbody\nadded" });
	});

	it("returns a typed missing-heading failure without publishing a revision", async () => {
		await seed(path, "# Tasks\nbody\n");
		const before = await snapshot();
		const response = await submit("tasks", "added");
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error: "heading_not_found" });
		expect(await snapshot()).toEqual(before);
	});

	it.each([
		["read-write", "", "# Tasks\ncurrent\n"],
		["write-only", "write", undefined],
	] as const)(
		"returns scoped current details for a stale %s heading append",
		async (_label, identity, expectedContent) => {
			const currentContent = "# Tasks\ncurrent\n";
			await seed(path, currentContent, 2);
			const before = await snapshot();
			const response = await testWorker.fetch(
				new Request(url, {
					method: "POST",
					headers: {
						...(identity ? { "X-Test-Identity": identity } : {}),
						"If-Match": formatETag(TEXT_FIXTURE_EPOCH, 1),
						"Idempotency-Key": "stale-heading-append-key",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ heading: "Tasks", text: "added" }),
				}),
				env,
			);

			expect(response.status).toBe(412);
			const failure = await response.json();
			expect(failure).toMatchObject({
				error: "precondition_failed",
				etag: formatETag(TEXT_FIXTURE_EPOCH, 2),
				hash: await hashContent(currentContent),
				deleted: false,
			});
			if (expectedContent === undefined)
				expect(failure).not.toHaveProperty("content");
			else expect(failure).toHaveProperty("content", expectedContent);
			expect(await snapshot()).toEqual(before);
		},
	);

	it("skips a YAML comment heading in frontmatter and keeps the frontmatter bytes", async () => {
		const frontmatter = "---\ntitle: x\n# Notes\n---\n";
		await seed(path, `${frontmatter}# Notes\nbody\n`);
		const response = await submit("Notes", "added");
		expect(response.status).toBe(200);
		await response.json();
		const read = await SELF.fetch(`https://worker.invalid/v1/files/${path}`, {
			headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
		});
		const content = TextReadResponseSchema.parse(await read.json()).content;
		expect(content).toBe(`${frontmatter}# Notes\nbody\nadded`);
	});

	it("ignores a fence line inside CRLF frontmatter and keeps its line endings", async () => {
		const frontmatter = "---\r\nsnippet: |\r\n  ```\r\n---\r\n";
		await seed(path, `${frontmatter}# Notes\r\nbody\r\n# Next\r\n`);
		const response = await submit("Notes", "added");
		expect(response.status).toBe(200);
		await response.json();
		const read = await SELF.fetch(`https://worker.invalid/v1/files/${path}`, {
			headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
		});
		expect(TextReadResponseSchema.parse(await read.json()).content).toBe(
			`${frontmatter}# Notes\r\nbody\r\nadded\r\n# Next\r\n`,
		);
	});

	it("refuses a heading that only a frontmatter line matches without publishing", async () => {
		await seed(path, "---\n# Notes\n---\nbody\n");
		const before = await snapshot();
		const response = await submit("Notes", "added");
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error: "heading_not_found" });
		expect(await snapshot()).toEqual(before);
	});

	it("inserts at EOF and ignores heading-shaped lines in fenced code", async () => {
		await seed(path, "```md\n# Tasks\n```\n# Tasks");
		const response = await submit("Tasks", "last");
		expect(response.status).toBe(200);
		await response.json();
		const read = await SELF.fetch(`https://worker.invalid/v1/files/${path}`, {
			headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
		});
		expect(TextReadResponseSchema.parse(await read.json()).content).toBe(
			"```md\n# Tasks\n```\n# Tasks\nlast",
		);
	});

	it("preserves mixed line endings around the insertion boundary", async () => {
		await seed(path, "# Main\r\n## Tasks\nbody\r# Next\nnext");
		const response = await submit("Tasks", "added");
		expect(response.status).toBe(200);
		await response.json();
		const read = await SELF.fetch(`https://worker.invalid/v1/files/${path}`, {
			headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
		});
		expect(TextReadResponseSchema.parse(await read.json()).content).toBe(
			"# Main\r\n## Tasks\nbody\radded\r# Next\nnext",
		);
	});

	it("replays its original receipt after an intervening edit", async () => {
		await seed(path, "# Tasks\nbody\n");
		const first = await submit("Tasks", "added");
		const firstEtag = first.headers.get("ETag");
		const intervening = await SELF.fetch(
			`https://worker.invalid/v1/files/${path}`,
			{
				method: "PUT",
				headers: {
					"If-Match": firstEtag ?? "",
					"X-Vault-Epoch": TEXT_FIXTURE_EPOCH,
				},
				body: "# Tasks\nnewer\n",
			},
		);
		expect(first.status).toBe(200);
		await first.json();
		expect(intervening.status).toBe(200);
		await intervening.json();
		const replay = await submit("Tasks", "added");
		expect(replay.status).toBe(200);
		await replay.json();
		expect(replay.headers.get("ETag")).toBe(firstEtag);
		const read = await SELF.fetch(`https://worker.invalid/v1/files/${path}`, {
			headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
		});
		expect(TextReadResponseSchema.parse(await read.json()).content).toBe(
			"# Tasks\nnewer\n",
		);
	});

	it("checks Durable Object revocation before a missing key failure", async () => {
		const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
		await runInDurableObject(stub, (_instance, state) => {
			state.storage.sql.exec(
				"INSERT INTO revoked_grants(grant_id, at) VALUES (?, ?)",
				"http-revoked-grant",
				10,
			);
		});
		const before = await snapshot();
		const beforeAdmission = await snapshotAdmission("http-revoked-client");
		const response = await testWorker.fetch(
			new Request(url, {
				method: "POST",
				headers: {
					"X-Test-Identity": "revoked",
					"If-Match": formatETag(TEXT_FIXTURE_EPOCH, 1),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ heading: "Tasks", text: "denied" }),
			}),
			env,
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: "revoked" });
		expect(await snapshot()).toEqual(before);
		expect(await snapshotAdmission("http-revoked-client")).toEqual(
			beforeAdmission,
		);
	});

	it("accepts escaped request text when decoded text and result fit the limit", async () => {
		await seed(path, "# Tasks\n");
		const text = "\n".repeat(500_000);
		const body = JSON.stringify({ heading: "Tasks", text });
		const bodyBytes = new TextEncoder().encode(body).byteLength;
		expect(bodyBytes).toBeGreaterThan(1_000_000);
		expect(bodyBytes).toBeLessThanOrEqual(6_100_000);
		expect(
			new TextEncoder().encode(`# Tasks\n${text}`).byteLength,
		).toBeLessThanOrEqual(1_000_000);
		const response = await SELF.fetch(url, {
			method: "POST",
			headers: {
				"If-Match": formatETag(TEXT_FIXTURE_EPOCH, 1),
				"Idempotency-Key": "escaped-heading-append-key",
				"Content-Type": "application/json",
			},
			body,
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			path,
			etag: formatETag(TEXT_FIXTURE_EPOCH, 2),
			size: 500_008,
			deleted: false,
		});
		const updated = await SELF.fetch(
			`https://worker.invalid/v1/files/${path}`,
			{
				headers: { "X-Vault-Epoch": TEXT_FIXTURE_EPOCH },
			},
		);
		expect(TextReadResponseSchema.parse(await updated.json()).content).toBe(
			`# Tasks\n${text}`,
		);
	});

	it("returns a typed result-size refusal and preserves a missing-key error", async () => {
		await seed(path, `# Tasks\n${"x".repeat(999_990)}`);
		const before = await snapshot();
		const oversized = await submit("Tasks", "0123456789");
		expect(oversized.status).toBe(413);
		expect(await oversized.json()).toMatchObject({ error: "text_too_large" });
		expect(await snapshot()).toEqual(before);
		const missingKey = await SELF.fetch(url, {
			method: "POST",
			headers: {
				"If-Match": formatETag(TEXT_FIXTURE_EPOCH, 1),
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ heading: "Tasks", text: "no" }),
		});
		expect(missingKey.status).toBe(428);
		expect(await missingKey.json()).toMatchObject({
			error: "idempotency_key_required",
		});
	});
});

/** Seed one current text revision with its expected exact ETag. */
async function seed(notePath: string, content: string, revision = 1) {
	const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
	await runInDurableObject(stub, (_instance, state) =>
		seedLiveTextState(state.storage, { path: notePath, content, revision }),
	);
}

/** Submit one operation with a stable key and an exact observed ETag. */
function submit(
	heading: string,
	text: string,
	revision = 1,
	key = "heading-append-key-01",
) {
	return SELF.fetch(url, {
		method: "POST",
		headers: {
			"If-Match": formatETag(TEXT_FIXTURE_EPOCH, revision),
			"Idempotency-Key": key,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ heading, text }),
	});
}

/** Hash exact UTF-8 content bytes for expected stale-conflict metadata. */
async function hashContent(content: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(content),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** Capture admission and idempotency records for one caller. */
async function snapshotAdmission(clientId: string) {
	const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
	return runInDurableObject(stub, (_instance, state) => ({
		admissions: state.storage.sql
			.exec(
				"SELECT * FROM operation_admissions WHERE client_id = ? ORDER BY id",
				clientId,
			)
			.toArray(),
		claims: state.storage.sql
			.exec(
				"SELECT * FROM mutation_claims WHERE client_id = ? ORDER BY client_id, key",
				clientId,
			)
			.toArray(),
	}));
}

/** Read durable rows that must stay unchanged after a rejected operation. */
async function snapshot() {
	const stub = env.VAULTS.get(env.VAULTS.idFromName("worker.invalid"));
	return runInDurableObject(stub, (_instance, state) => ({
		files: state.storage.sql
			.exec("SELECT * FROM files ORDER BY path")
			.toArray(),
		revisions: state.storage.sql
			.exec("SELECT * FROM revisions ORDER BY path, rev")
			.toArray(),
		changes: state.storage.sql
			.exec("SELECT * FROM changes ORDER BY seq")
			.toArray(),
		receipts: state.storage.sql
			.exec("SELECT * FROM receipts ORDER BY client_id, key")
			.toArray(),
	}));
}
