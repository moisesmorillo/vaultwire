import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatReference, referenceFingerprints } from "@memory-core/format";
import { textFingerprint } from "@memory-core/session";
import { stagedSessionKeys, stageEntry } from "@memory-core/staging";
import {
	ETAG_A,
	MEMORY_A,
	MEMORY_B,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** One snippet in the shape that the recall route returns. */
function snippet(memory_id: string, condition: string, conclusion: string) {
	return {
		memory_id,
		scope: "project" as const,
		scope_label: "github.com/example/repo",
		etag: ETAG_A,
		condition,
		conclusion,
	};
}

describe("referenceFingerprints", () => {
	it("gives the fingerprint of every condition and learning of a real reference block", () => {
		const block = formatReference([
			snippet(
				MEMORY_A,
				"When a hook needs the session",
				"Read CLAUDE_PID\nin both.",
			),
			snippet(MEMORY_B, "When tests hang", "Set a timeout of 30 s."),
		]);
		expect(block).toBeDefined();
		expect(new Set(referenceFingerprints(block ?? ""))).toEqual(
			new Set(
				[
					"When a hook needs the session",
					"Read CLAUDE_PID\nin both.",
					"When tests hang",
					"Set a timeout of 30 s.",
				].map(textFingerprint),
			),
		);
	});

	it("finds the blocks inside a longer text and ignores other text", () => {
		const block = formatReference([snippet(MEMORY_A, "Cond", "Learn")]) ?? "";
		expect(
			referenceFingerprints(
				`before\ncondition: x\nlearning: y\n${block}\nafter`,
			),
		).toEqual([textFingerprint("Cond"), textFingerprint("Learn")]);
		expect(referenceFingerprints("No match for these terms.")).toEqual([]);
	});
});

describe("stagedSessionKeys", () => {
	it("lists only the keys whose staging file holds entries", async () => {
		const runtime = await testRuntime();
		expect(await stagedSessionKeys(runtime)).toEqual([]);
		const folder = join(runtime.directories.state, "staging");
		await mkdir(folder, { recursive: true });
		await writeFile(
			join(folder, "pi-empty.json"),
			'{"version":1,"entries":[]}',
		);
		await writeFile(join(folder, "broken.json"), "not json");
		expect(await stagedSessionKeys(runtime)).toEqual([]);
		for (const session_key of ["pi-b", "pi-a"])
			await stageEntry(
				runtime,
				{
					staging_id: `s-${session_key}`,
					session_key,
					host_session_id: session_key,
					binding_id: "binding",
					client_id: "client",
					created_at: 1,
					turn_id: "turn",
					key: MEMORY_A,
					intent: "create",
					recalled_ids: [],
					candidate: {
						schema_version: 1,
						kind: "convention",
						condition: "When a fixture runs",
						learning: "Stage one entry.",
						evidence: [
							{ type: "user_statement", observation: "The owner said so." },
						],
						source: "packages/memory-core/src/staging.ts",
						recalled_ids: [],
					},
					attestation: [{ type: "user_statement", observed_turn: "turn" }],
					epoch: null,
					attempts: 0,
				},
				32,
			);
		expect(await stagedSessionKeys(runtime)).toEqual(["pi-a", "pi-b"]);
		expect(await stagedSessionKeys(runtime, { prefix: "pi-b" })).toEqual([
			"pi-b",
		]);
		expect(await stagedSessionKeys(runtime, { prefix: "claude-" })).toEqual([]);
		let checks = 0;
		expect(
			await stagedSessionKeys(runtime, {
				prefix: "pi-",
				expired: () => ++checks > 1,
			}),
		).toEqual(["pi-a"]);
	});
});
