import { issueToken } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	mutationReceipt,
	partialEditReceipt,
	readNote,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { describe, expect, it } from "vitest";

/**
 * Average UTF-8 bytes per model output token in the time estimate.
 * This is a fixed estimate, not a measurement.
 */
const BYTES_PER_TOKEN = 4;

/**
 * Model output rate in tokens per second for the time estimate.
 * This is a fixed estimate, not a measurement.
 */
const OUTPUT_TOKENS_PER_SECOND = 50;

/** One measured flow: write argument bytes, measured tool time, and the estimated agent time. */
type FlowResult = {
	/** Flow label printed in the table. */
	flow: string;
	/** UTF-8 bytes of the JSON arguments of the write call. */
	input_bytes: number;
	/** Measured wall time of the read and write tool calls, in milliseconds. */
	tool_ms: number;
	/** Estimated time for the agent to emit the write arguments plus `tool_ms`, in milliseconds. */
	estimated_agent_ms: number;
};

/** Return the UTF-8 byte length of a JSON value. */
function jsonBytes(value: unknown): number {
	return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/**
 * Estimate agent time for one write: output tokens at the fixed rate plus measured tool time.
 * Tokens are `input_bytes / BYTES_PER_TOKEN`.
 */
function estimatedAgentMs(inputBytes: number, toolMs: number): number {
	const tokens = inputBytes / BYTES_PER_TOKEN;
	return Math.round((tokens / OUTPUT_TOKENS_PER_SECOND) * 1_000 + toolMs);
}

/** Build a synthetic 17 KB plan with 10 weekly sections of 20 open tasks each. */
function syntheticPlan(): string {
	const lines = ["# Synthetic plan", ""];
	for (let week = 1; week <= 10; week += 1) {
		lines.push(`## Week ${week}`, "");
		for (let task = 0; task < 20; task += 1)
			lines.push(
				`- [ ] W${week}-T${String(task).padStart(2, "0")} review synthetic checklist item ${"x".repeat(40)}`,
			);
		lines.push("");
	}
	return lines.join("\n");
}

describe("partial edit benchmark", () => {
	it("needs far fewer write bytes and less estimated agent time than a full rewrite", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const content = syntheticPlan();
		expect(new TextEncoder().encode(content).byteLength).toBeGreaterThan(
			17_000,
		);
		const target = "- [ ] W7-T13 review";
		const done = "- [x] W7-T13 review";
		const paths = ["full", "partial"].map(
			(label) => `Agents/bench-${label}-${crypto.randomUUID()}.md`,
		);
		const created = await Promise.all(
			paths.map(async (path) =>
				mutationReceipt(
					await callTool(token, "create_note", { path, epoch, content }),
				),
			),
		);

		const fullStart = performance.now();
		const full = await readNote(token, paths[0] ?? "");
		const fullArgs = {
			path: paths[0],
			etag: full.etag,
			content: (full.content ?? "").replace(target, done),
		};
		await mutationReceipt(await callTool(token, "update_note", fullArgs));
		const fullMs = performance.now() - fullStart;

		const partialStart = performance.now();
		const section = await toolResult(
			await callTool(token, "read_section", {
				path: paths[1],
				heading: "Week 7",
				include_url: false,
			}),
		);
		const sectionValue = section.structuredContent as {
			etag: string;
			content: string;
		};
		expect(sectionValue.content).toContain(target);
		expect(sectionValue.etag).toBe(created[1]?.etag);
		const partialArgs = {
			path: paths[1],
			etag: sectionValue.etag,
			old_string: target,
			new_string: done,
			idempotency_key: `bench-${crypto.randomUUID()}`,
		};
		await partialEditReceipt(
			await callTool(token, "replace_in_note", partialArgs),
		);
		const partialMs = performance.now() - partialStart;

		expect((await readNote(token, paths[1] ?? "")).content).toBe(
			(await readNote(token, paths[0] ?? "")).content,
		);
		const results: FlowResult[] = [
			{
				flow: "read_note + update_note",
				input_bytes: jsonBytes(fullArgs),
				tool_ms: Math.round(fullMs),
				estimated_agent_ms: estimatedAgentMs(jsonBytes(fullArgs), fullMs),
			},
			{
				flow: "read_section + replace_in_note",
				input_bytes: jsonBytes(partialArgs),
				tool_ms: Math.round(partialMs),
				estimated_agent_ms: estimatedAgentMs(jsonBytes(partialArgs), partialMs),
			},
		];
		console.log(
			`flow | input_bytes | tool_ms | estimated_agent_ms (${BYTES_PER_TOKEN} bytes/token, ${OUTPUT_TOKENS_PER_SECOND} tokens/s)`,
		);
		for (const row of results)
			console.log(
				`${row.flow} | ${row.input_bytes} | ${row.tool_ms} | ${row.estimated_agent_ms}`,
			);
		const [rewrite, partial] = results;
		expect(partial?.input_bytes).toBeLessThan(1_000);
		expect(rewrite?.input_bytes).toBeGreaterThan(17_000);
		expect(
			partial?.estimated_agent_ms ?? Number.POSITIVE_INFINITY,
		).toBeLessThan(rewrite?.estimated_agent_ms ?? 0);
	});
});
