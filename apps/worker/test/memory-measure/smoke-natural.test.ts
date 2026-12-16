import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOSTS } from "@worker-tooling/memory-measure/fixtures";
import {
	NATURAL_SCENARIOS,
	naturalStatus,
	naturalSummary,
	proposeCalls,
	savedEntries,
	writeNaturalProject,
} from "@worker-tooling/memory-measure/smoke-natural";
import { afterEach, describe, expect, it } from "vitest";

/** Folders to remove after each test. */
const folders: string[] = [];

afterEach(async () => {
	for (const folder of folders.splice(0))
		await rm(folder, { recursive: true, force: true });
});

describe("natural smoke scenarios", () => {
	it("names memory in no prompt", () => {
		expect(NATURAL_SCENARIOS.map((item) => item.name)).toEqual([
			"decision",
			"fix",
			"small_talk",
			"diagnose",
			"known",
			"question",
		]);
		expect(
			NATURAL_SCENARIOS.filter((item) => item.saves).map((item) => item.name),
		).toEqual(["decision", "fix"]);
		for (const { prompt } of NATURAL_SCENARIOS)
			expect(prompt).not.toMatch(
				/memor|remember|save|store|\bnote|record|propose|later session/i,
			);
	});

	it("writes a project whose test fails until the generator runs", async () => {
		const folder = await mkdtemp(join(tmpdir(), "vw-measure-natural-"));
		folders.push(folder);
		await writeNaturalProject(folder);
		/** Exit code of `bun` with `args` in the project. */
		const bun = (...args: string[]) => {
			try {
				execFileSync("bun", args, { cwd: folder, stdio: "ignore" });
				return 0;
			} catch (error) {
				return (error as { status: number }).status;
			}
		};
		expect(bun("test")).toBe(1);
		// The failure of `diagnose` and `known` has no cause in the repository.
		expect(bun("scripts/labels.ts")).toBe(1);
		expect(bun("scripts/rates.ts")).toBe(0);
		expect(bun("test")).toBe(0);
	});
});

describe("natural smoke result", () => {
	it("counts a replaced note as saved, and a deleted one as nothing", () => {
		expect(savedEntries(["a", "b"], ["a", "b2"])).toBe(1);
		expect(savedEntries(["a"], ["a", "a"])).toBe(1);
		expect(savedEntries(["a", "b"], ["a"])).toBe(0);
	});

	it("counts the passed runs, the calls and the saved entries of each session", () => {
		/** One run of the session `fix` on `host`. */
		const run = (
			host: "codex" | "pi",
			status: "pass" | "fail" | "skipped",
			saved: number,
		) => ({ host, session: "fix" as const, status, calls: 1, saved });
		expect(
			naturalSummary([
				run("codex", "pass", 1),
				run("codex", "fail", 0),
				run("pi", "skipped", 0),
			]),
		).toEqual([
			{
				host: "codex",
				session: "fix",
				runs: 2,
				passed: 1,
				withSave: 1,
				calls: 2,
			},
		]);
	});

	it("counts the propose calls in the JSON events of each host", () => {
		const events = {
			claude: {
				type: "assistant",
				message: {
					content: [
						{ type: "text", text: "memory_propose" },
						{
							type: "tool_use",
							name: "mcp__vaultwire-memory__memory_propose",
							input: {},
						},
					],
				},
			},
			codex: {
				type: "item.completed",
				item: { type: "mcp_tool_call", tool: "memory_propose" },
			},
			pi: { type: "tool_execution_start", toolName: "memory_propose" },
		};
		for (const host of HOSTS) {
			const line = JSON.stringify(events[host]);
			expect(proposeCalls(host, `not json\n${line}\n{"type":"x"}\n`)).toBe(1);
			expect(proposeCalls(host, "")).toBe(0);
		}
	});

	it("passes a work session with a saved entry, and small talk without one", () => {
		const [decision, , talk] = NATURAL_SCENARIOS;
		expect(naturalStatus(decision, { exitCode: 0, saved: 1 })).toBe("pass");
		expect(naturalStatus(decision, { exitCode: 0, saved: 0 })).toBe("fail");
		expect(naturalStatus(talk, { exitCode: 0, saved: 0 })).toBe("pass");
		expect(naturalStatus(talk, { exitCode: 0, saved: 1 })).toBe("fail");
		expect(naturalStatus(talk, { exitCode: 1, saved: 0 })).toBe("fail");
	});
});
