import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { importItem, MEMORY_IMPORT_TOOL } from "@memory-core/index";
import {
	EPOCH,
	enrolledService,
	FIXTURE_ACCESS,
	makeRepository,
} from "@memory-core/test-fixtures/service";
import { MemoryImportStageRequestSchema } from "@vaultwire/protocol";
import { expect, it } from "vitest";

/** One fact from an external store, without adapter fields. */
const ITEM = {
	kind: "decision",
	condition: "When changing the parser",
	learning: "Keep offsets in bytes for the wire format.",
	origin: "codex",
	scope_hint: "project",
};

/** Host session for one temporary checkout. */
function context(cwd: string) {
	return { cwd, sessionKey: "test-import", hostSessionId: "session-0001" };
}

it("lists only the five strict import fields", () => {
	expect(MEMORY_IMPORT_TOOL.inputSchema).toMatchObject({
		additionalProperties: false,
		required: Object.keys(ITEM),
	});
});

it("sends one authenticated fact, strips extra fields and IDs, and leaves local staging empty", async () => {
	const { runtime, service, repository } = await enrolledService({});
	const staging = join(runtime.directories.state, "staging");
	await mkdir(staging, { recursive: true });
	const session = context(repository.path);
	expect(await importItem(runtime, session, ITEM)).toEqual({
		result: "staged",
	});
	const requests = service.seen.filter((r) => r.path === "/memory/v1/import");
	expect(requests).toHaveLength(1);
	expect(requests[0]?.headers.authorization).toBe(`Bearer ${FIXTURE_ACCESS}`);
	expect(MemoryImportStageRequestSchema.parse(requests[0]?.body)).toMatchObject(
		{ session: session.hostSessionId, epoch: EPOCH, item: ITEM },
	);
	expect(await readdir(staging)).toEqual([]);
});

it.each([
	[200, { result: "duplicate" }, { result: "duplicate" }],
	[200, { result: "retired" }, { result: "retired" }],
	[200, { result: "staged" }, { refused: "unavailable" }],
	[404, {}, { refused: "unsupported" }],
	[401, {}, { refused: "forbidden" }],
	[403, {}, { refused: "forbidden" }],
	[
		429,
		{ error: "capped", message: "slow", retry_after: 17, future: true },
		{ refused: "capped", retry_after: 17 },
	],
	[429, { error: "capped", message: "full" }, { refused: "capped" }],
	[
		409,
		{ error: "epoch_mismatch", message: "old" },
		{ refused: "epoch_changed" },
	],
	[
		422,
		{ error: "invalid_candidate", message: "unsafe" },
		{ refused: "invalid_candidate" },
	],
] as const)("maps %i %j without a retry", async (status, body, expected) => {
	const { runtime, service, repository } = await enrolledService({
		"POST /memory/v1/import": () => ({ status, body }),
	});
	expect(await importItem(runtime, context(repository.path), ITEM)).toEqual(
		expected,
	);
	expect(
		service.seen.filter((r) => r.path === "/memory/v1/import"),
	).toHaveLength(1);
});

it("refuses a late reply", async () => {
	const { runtime, repository } = await enrolledService({
		"POST /memory/v1/import": () => ({
			status: 200,
			body: { result: "duplicate" },
			delayMs: 5200,
		}),
	});
	expect(await importItem(runtime, context(repository.path), ITEM)).toEqual({
		refused: "timeout",
	});
}, 10000);

it("refuses unbound, unsafe and invalid facts before any request", async () => {
	const { runtime, service, repository } = await enrolledService({});
	expect(
		await importItem(runtime, context((await makeRepository()).path), ITEM),
	).toEqual({ refused: "not_enrolled" });
	const secret = `ghp_${"aB3".repeat(12)}`;
	for (const extra of [
		{ learning: secret },
		{ condition: secret },
		{ schema_version: 1 },
		// One byte above the protocol limit of 1,024 combined UTF-8 bytes.
		{ condition: "é".repeat(12) + "a", learning: "a".repeat(1000) },
	]) {
		expect(
			await importItem(runtime, context(repository.path), {
				...ITEM,
				...extra,
			}),
		).toEqual({ refused: "invalid_candidate" });
	}
	expect(service.seen).toEqual([]);
});
