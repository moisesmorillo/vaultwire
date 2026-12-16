/** Template rules of each host, and the calls that the real hook files give. */
import {
	eventCalls,
	fillTemplates,
} from "@worker-tooling/memory-measure/hook-templates";
import { describe, expect, it } from "vitest";

/** Template of the field `path`. */
const template = (path: string) => `$\{${path}}`;

describe("fillTemplates", () => {
	const input = {
		event: "Stop",
		command: template("tool_input.command"),
		flag: template("flag"),
		absent: template("tool_response.none"),
	};
	const payload = { tool_input: { command: "ls" }, flag: true };

	it("gives Claude Code texts, and an empty text for an absent field", () => {
		expect(fillTemplates("claude", input, payload)).toEqual({
			event: "Stop",
			command: "ls",
			flag: "true",
			absent: "",
		});
	});

	it("keeps the JSON type for Codex, and drops a hook with an absent field", () => {
		const { absent: _absent, ...present } = input;
		expect(fillTemplates("codex", present, payload)).toEqual({
			event: "Stop",
			command: "ls",
			flag: true,
		});
		expect(fillTemplates("codex", input, payload)).toBeUndefined();
	});
});

describe("eventCalls", () => {
	it.each(["claude", "codex"] as const)(
		"runs one server call and the check for a %s prompt",
		(host) => {
			const { calls, commands } = eventCalls(host, "UserPromptSubmit", {
				session_id: "s",
				cwd: "/repo",
				transcript_path: null,
				turn_id: "t",
				prompt: "fix it",
			});
			expect(calls).toHaveLength(1);
			expect(calls[0]).toMatchObject({
				tool: "host_event",
				arguments: { hook_event_name: "UserPromptSubmit", prompt: "fix it" },
			});
			expect(commands).toEqual(["PromptCheck"]);
		},
	);
});
