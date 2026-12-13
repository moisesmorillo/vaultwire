import { programCommands } from "@memory-codex/program";
import { describe, expect, it } from "vitest";

describe("programCommands", () => {
	it("names the program bundle with the core commands", () => {
		expect(programCommands("/opt/plugin/dist/cli.js")).toEqual({
			enroll: 'node "/opt/plugin/dist/cli.js" enroll',
			flush: 'node "/opt/plugin/dist/cli.js" flush',
		});
	});

	it("gives a fixed text for a path that needs a shell escape", () => {
		expect(programCommands('/opt/a"b/dist/cli.js').enroll).toBe(
			'node "<plugin folder>/dist/cli.js" enroll',
		);
		expect(programCommands("relative/cli.js").flush).toBe(
			'node "<plugin folder>/dist/cli.js" flush',
		);
	});
});
