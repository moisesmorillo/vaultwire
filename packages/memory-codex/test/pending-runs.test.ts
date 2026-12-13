import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
	MAX_PENDING_RUNS,
	readPendingRuns,
	writePendingRuns,
} from "@memory-codex/pending-runs";
import { testRuntime } from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** One pending run of `id`. */
const run = (id: string) => ({
	tool_use_id: id,
	command: "bun run test",
	transcript_path: "/x/rollout-a.jsonl",
});

describe("pending runs", () => {
	it("stores the runs of one thread in a 0600 file and removes the file when empty", async () => {
		const runtime = await testRuntime();
		await writePendingRuns(runtime, "codex-1-a", [run("exec-1")]);
		expect(await readPendingRuns(runtime, "codex-1-a")).toEqual([
			run("exec-1"),
		]);
		expect(await readPendingRuns(runtime, "codex-1-b")).toEqual([]);
		const path = join(
			runtime.directories.state,
			"codex",
			"pending",
			"codex-1-a.json",
		);
		expect((await stat(path)).mode & 0o777).toBe(0o600);
		await writePendingRuns(runtime, "codex-1-a", []);
		await expect(stat(path)).rejects.toThrow();
	});

	it("keeps only the newest runs up to the limit", async () => {
		const runtime = await testRuntime();
		const runs = Array.from({ length: MAX_PENDING_RUNS + 3 }, (_, index) =>
			run(`exec-${index}`),
		);
		await writePendingRuns(runtime, "codex-1-a", runs);
		const stored = await readPendingRuns(runtime, "codex-1-a");
		expect(stored).toHaveLength(MAX_PENDING_RUNS);
		expect(stored[0]?.tool_use_id).toBe("exec-3");
	});

	it("reads a bad file as no runs and refuses a bad key", async () => {
		const runtime = await testRuntime();
		expect(await readPendingRuns(runtime, "../x")).toEqual([]);
		await expect(
			writePendingRuns(runtime, "../x", [run("e")]),
		).rejects.toThrow();
	});
});
