import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOSTS } from "@worker-tooling/memory-measure/fixtures";
import {
	NATURAL_SCENARIOS,
	naturalStatus,
	proposeCalls,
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
		]);
		for (const { prompt } of NATURAL_SCENARIOS)
			expect(prompt).not.toMatch(
				/memor|remember|save|store|note|record|propose|later session/i,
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
		expect(bun("scripts/rates.ts")).toBe(0);
		expect(bun("test")).toBe(0);
	});
});

describe("natural smoke result", () => {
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
