import { readFileSync } from "node:fs";
import { parseHookInput } from "@memory-codex/hook-io";
import { describe, expect, it } from "vitest";

/** Hook payloads that Codex 0.175.0 sent in the probe, with local paths replaced. */
const probe = JSON.parse(
	readFileSync(
		new URL("fixtures/codex-0.175.0-hooks.json", import.meta.url),
		"utf8",
	),
) as Record<string, Record<string, unknown>>;

describe("parseHookInput", () => {
	it("parses the recorded UserPromptSubmit payload", () => {
		expect(parseHookInput(JSON.stringify(probe.userPromptSubmit))).toEqual({
			event: "UserPromptSubmit",
			sessionId: "01a27070-89f7-7832-a0d6-6b45c63c89dd",
			turnId: "01a27070-8f51-7021-993c-f5daccfde345",
			subagent: false,
			cwd: "/work/repo",
			transcriptPath: probe.userPromptSubmit?.transcript_path,
			prompt: probe.userPromptSubmit?.prompt,
		});
	});

	it("parses a SessionStart payload, which has no turn ID", () => {
		const {
			turn_id: _turn,
			prompt: _prompt,
			...common
		} = probe.userPromptSubmit ?? {};
		for (const transcript_path of [common.transcript_path, null])
			expect(
				parseHookInput(
					JSON.stringify({
						...common,
						transcript_path,
						hook_event_name: "SessionStart",
						source: "startup",
					}),
				),
			).toEqual({
				event: "SessionStart",
				sessionId: "01a27070-89f7-7832-a0d6-6b45c63c89dd",
				cwd: "/work/repo",
			});
	});

	it("parses the recorded Stop payload", () => {
		expect(parseHookInput(JSON.stringify(probe.stop))).toEqual({
			event: "Stop",
			sessionId: "01a27070-89f7-7832-a0d6-6b45c63c89dd",
			turnId: "01a27070-8f51-7021-993c-f5daccfde345",
			subagent: false,
			cwd: "/work/repo",
			transcriptPath: probe.stop?.transcript_path,
			stopHookActive: false,
		});
	});

	it("parses the recorded PostToolUse payloads of the shell tool", () => {
		for (const [fixture, command] of [
			["postToolUsePass", "true"],
			["postToolUseFail", "false"],
		] as const) {
			expect(parseHookInput(JSON.stringify(probe[fixture]))).toEqual({
				event: "PostToolUse",
				sessionId: "01a27070-89f7-7832-a0d6-6b45c63c89dd",
				turnId: "01a27070-8f51-7021-993c-f5daccfde345",
				subagent: false,
				cwd: "/work/repo",
				toolName: "Bash",
				command,
				toolUseId: probe[fixture]?.tool_use_id,
				output: "",
				transcriptPath: probe[fixture]?.transcript_path,
			});
		}
	});

	it("parses an ephemeral PostToolUse without transcript_path", () => {
		const { transcript_path: _omitted, ...input } = probe.postToolUsePass ?? {};
		expect(parseHookInput(JSON.stringify(input))).toMatchObject({
			event: "PostToolUse",
			command: "true",
			transcriptPath: undefined,
		});
	});

	it("accepts unknown extra fields", () => {
		const input = { ...probe.userPromptSubmit, future_field: { a: 1 } };
		expect(parseHookInput(JSON.stringify(input))?.event).toBe(
			"UserPromptSubmit",
		);
	});

	it("gives undefined for a missing session ID, malformed JSON or an unknown event", () => {
		const { session_id: _omitted, ...noSession } = probe.userPromptSubmit ?? {};
		expect(parseHookInput(JSON.stringify(noSession))).toBeUndefined();
		expect(parseHookInput("{not json")).toBeUndefined();
		expect(parseHookInput("")).toBeUndefined();
		expect(
			parseHookInput(
				JSON.stringify({ ...probe.stop, hook_event_name: "PreCompact" }),
			),
		).toBeUndefined();
	});

	it("gives a PostToolUse input without a command when the tool is not the shell", () => {
		const input = {
			...probe.postToolUsePass,
			tool_name: "apply_patch",
			tool_input: { patch: "x" },
		};
		expect(parseHookInput(JSON.stringify(input))).toMatchObject({
			event: "PostToolUse",
			toolName: "apply_patch",
			command: undefined,
		});
	});
});
