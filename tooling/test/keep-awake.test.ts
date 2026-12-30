import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { keepAwakeCommand } from "@tooling/keep-awake";
import { describe, expect, it } from "vitest";

/** Repository root. */
const root = fileURLToPath(new URL("../../", import.meta.url));

/** Command that the wrapper gets in each case. */
const command = ["bun", "run", "--filter", "@vaultwire/*", "test"];

describe("keepAwakeCommand", () => {
	it("holds a sleep assertion for the command on macOS", () => {
		expect(keepAwakeCommand("darwin", true, command)).toEqual([
			"caffeinate",
			"-i",
			"-s",
			...command,
		]);
	});

	it("runs the command directly when caffeinate is absent", () => {
		expect(keepAwakeCommand("darwin", false, command)).toEqual(command);
	});

	it("runs the command directly on other platforms", () => {
		expect(keepAwakeCommand("linux", true, command)).toEqual(command);
		expect(keepAwakeCommand("win32", true, command)).toEqual(command);
	});
});

describe("keep-awake command line", () => {
	it("returns the exit code of the command", () => {
		const result = spawnSync(
			"bun",
			[join(root, "tooling/keep-awake.ts"), "bun", "-e", "process.exit(7)"],
			{ encoding: "utf8" },
		);
		expect(result.status).toBe(7);
	});

	it("fails without a command", () => {
		const result = spawnSync("bun", [join(root, "tooling/keep-awake.ts")], {
			encoding: "utf8",
		});
		expect(result.status).toBe(2);
		expect(result.stderr).toContain("Usage");
	});
});

describe("root test script", () => {
	it("runs the workspace tests through the wrapper", () => {
		const scripts = JSON.parse(
			readFileSync(join(root, "package.json"), "utf8"),
		).scripts;
		expect(scripts.test).toBe(
			"bun tooling/keep-awake.ts bun run --filter '@vaultwire/*' test",
		);
	});
});
