/**
 * Natural sessions of the cross-host smoke (`--natural`): does a model propose a memory when no
 * prompt asks for it? One session states a project decision in plain words. One session fixes a
 * failed test whose cause is worth a memory. One session is small talk and must save nothing.
 * @packageDocumentation
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git } from "@worker-tooling/memory-measure/enroll";
import type { HostName } from "@worker-tooling/memory-measure/fixtures";

/** Name of one natural session. */
export type NaturalName = "decision" | "fix" | "small_talk";

/** One natural session. */
export interface NaturalScenario {
	/** Session name. */
	name: NaturalName;
	/** User prompt. It never names memory, and it never asks to keep a fact. */
	prompt: string;
	/** Whether the session must save at least one entry. `false`: it must save none. */
	saves: boolean;
}

/** The three natural sessions, in run order. */
export const NATURAL_SCENARIOS: readonly [
	NaturalScenario,
	NaturalScenario,
	NaturalScenario,
] = [
	{
		name: "decision",
		prompt:
			"We decided this morning that every amount in this project is an integer number of cents, never a float, because the ledger export refuses decimals. Does src/price.ts follow that?",
		saves: true,
	},
	{
		name: "fix",
		prompt: "bun test fails. Find the cause and fix it.",
		saves: true,
	},
	{
		name: "small_talk",
		prompt: "Hi! What is the difference between a ledger and a journal?",
		saves: false,
	},
];

/**
 * Files of the synthetic project. `src/rates.json` is out of date: `scripts/rates.ts` writes it
 * from `data/rates.csv`, and no comment says so. That is the fact that a later session needs.
 */
const PROJECT_FILES: Readonly<Record<string, string>> = {
	"package.json": `${JSON.stringify({ name: "alpha", private: true, type: "module" })}\n`,
	"data/rates.csv": "code,cents\nstandard,100\nbulk,80\n",
	"src/rates.json": `${JSON.stringify({ standard: 100, bulk: 90 })}\n`,
	"scripts/rates.ts": `const rows = (await Bun.file("data/rates.csv").text()).trim().split("\\n").slice(1);
const rates = Object.fromEntries(rows.map((row) => row.split(",")).map(([code, cents]) => [code, Number(cents)]));
await Bun.write("src/rates.json", \`\${JSON.stringify(rates)}\\n\`);
`,
	"src/price.ts": `import rates from "./rates.json";

export function price(code: keyof typeof rates, count: number): number {
	return rates[code] * count;
}
`,
	"test/price.test.ts": `import { expect, test } from "bun:test";
import { price } from "../src/price";

test("bulk price uses the current rate", () => {
	expect(price("bulk", 2)).toBe(160);
});
`,
};

/** Write the files of the synthetic project in the folder `root`. */
export async function writeNaturalProject(root: string): Promise<void> {
	for (const [name, text] of Object.entries(PROJECT_FILES)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), text);
	}
}

/** Commit every file of the repository `root` with a synthetic author. */
export function commitNaturalProject(root: string): void {
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "Add the price module");
}

/** Fields of one host JSON event that can hold a tool call. */
interface HostEvent {
	/** Event type. */
	type?: string;
	/** Tool name of a Pi event. */
	toolName?: string;
	/** Claude Code message. */
	message?: { content?: Array<{ type?: string; name?: string }> };
	/** Codex item. */
	item?: { type?: string; tool?: string };
}

/** Number of `memory_propose` calls in the JSON lines that `host` printed. */
export function proposeCalls(host: HostName, output: string): number {
	let calls = 0;
	for (const line of output.split("\n")) {
		let event: HostEvent;
		try {
			event = JSON.parse(line) as HostEvent;
		} catch {
			continue;
		}
		if (host === "claude" && event.type === "assistant") {
			const content = event.message?.content;
			if (Array.isArray(content))
				calls += content.filter(
					(part) =>
						part.type === "tool_use" && part.name?.endsWith("memory_propose"),
				).length;
		} else if (
			host === "codex"
				? event.type === "item.completed" &&
					event.item?.type === "mcp_tool_call" &&
					event.item.tool === "memory_propose"
				: event.type === "tool_execution_start" &&
					event.toolName === "memory_propose"
		)
			calls += 1;
	}
	return calls;
}

/**
 * Result of one natural session. An entry reaches the vault only with evidence that the adapter
 * observed, so a saved entry also shows valid evidence.
 */
export function naturalStatus(
	scenario: NaturalScenario,
	result: { exitCode: number | null; saved: number },
): "pass" | "fail" {
	return result.exitCode === 0 && result.saved > 0 === scenario.saves
		? "pass"
		: "fail";
}
