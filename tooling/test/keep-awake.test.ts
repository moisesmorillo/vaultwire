import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAFFEINATE, exitCodeOf, keepAwakeCommand } from "@tooling/keep-awake";
import { describe, expect, it } from "vitest";

/** Repository root. */
const root = fileURLToPath(new URL("../../", import.meta.url));

/** Path of the wrapper script. */
const wrapper = join(root, "tooling/keep-awake.ts");

/** Command that the wrapper gets in each case. */
const command = ["bun", "run", "--filter", "@vaultwire/*", "test"];

/** Run the wrapper with the given arguments and environment changes. */
function runWrapper(args: string[], env: Record<string, string> = {}) {
	return spawnSync("bun", [wrapper, ...args], {
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
}

/** Wait until the file exists, for no more than 10 seconds. */
async function waitForFile(path: string): Promise<void> {
	for (let turn = 0; turn < 200 && !existsSync(path); turn++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	expect(existsSync(path)).toBe(true);
}

/** Tell if a process with this id is alive. */
function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe("keepAwakeCommand", () => {
	it("holds a sleep assertion for the command on macOS", () => {
		expect(keepAwakeCommand("darwin", CAFFEINATE, command)).toEqual([
			"/usr/bin/caffeinate",
			"-i",
			"-s",
			...command,
		]);
	});

	it("runs the command directly when caffeinate is absent", () => {
		expect(keepAwakeCommand("darwin", null, command)).toEqual(command);
	});

	it("runs the command directly on other platforms", () => {
		expect(keepAwakeCommand("linux", CAFFEINATE, command)).toEqual(command);
		expect(keepAwakeCommand("win32", CAFFEINATE, command)).toEqual(command);
	});
});

describe("exitCodeOf", () => {
	it("gives the status of a command that ended", () => {
		expect(exitCodeOf(0, null)).toBe(0);
		expect(exitCodeOf(7, null)).toBe(7);
	});

	it("gives 128 plus the signal number for a stopped command", () => {
		expect(exitCodeOf(null, "SIGTERM")).toBe(143);
		expect(exitCodeOf(null, "SIGKILL")).toBe(137);
	});

	it("gives 1 when no status and no signal exist", () => {
		expect(exitCodeOf(null, null)).toBe(1);
	});
});

describe("keep-awake command line", () => {
	it("returns the exit code of the command", () => {
		expect(runWrapper(["bun", "-e", "process.exit(7)"]).status).toBe(7);
	});

	it("passes the output and each argument unchanged", () => {
		const result = runWrapper([
			"bun",
			"-e",
			"console.log(JSON.stringify(process.argv.slice(-2)))",
			"--",
			"@vaultwire/*",
			"two words",
		]);
		expect(result.status).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual(["@vaultwire/*", "two words"]);
	});

	it("fails without a command", () => {
		const result = runWrapper([]);
		expect(result.status).toBe(2);
		expect(result.stderr).toContain("Usage");
	});

	it("gives 127 for a command that does not exist", () => {
		const result = runWrapper(["vaultwire-no-such-command"], {
			KEEP_AWAKE_CAFFEINATE: "",
		});
		expect(result.status).toBe(127);
	});

	it.skipIf(process.platform !== "darwin")(
		"runs the command through the sleep assertion tool on macOS",
		() => {
			const directory = mkdtempSync(join(tmpdir(), "keep-awake-"));
			const fake = join(directory, "caffeinate");
			writeFileSync(fake, '#!/bin/sh\necho "fake $1 $2"\nshift 2\nexec "$@"\n');
			chmodSync(fake, 0o755);
			const result = runWrapper(["bun", "-e", "console.log('ran')"], {
				KEEP_AWAKE_CAFFEINATE: fake,
			});
			expect(result.status).toBe(0);
			expect(result.stdout).toBe("fake -i -s\nran\n");
		},
	);

	it.skipIf(process.platform === "win32")(
		"stops the command when a signal stops only the wrapper",
		async () => {
			const directory = mkdtempSync(join(tmpdir(), "keep-awake-"));
			const pidFile = join(directory, "pid");
			const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
			const child = spawn("bun", [wrapper, "bun", "-e", script], {
				stdio: "ignore",
				env: { ...process.env, KEEP_AWAKE_CAFFEINATE: "" },
			});
			await waitForFile(pidFile);
			const inner = Number(readFileSync(pidFile, "utf8"));
			expect(isAlive(inner)).toBe(true);
			const ended = new Promise<number | null>((resolve) =>
				child.on("exit", (status) => resolve(status)),
			);
			child.kill("SIGTERM");
			expect(await ended).toBe(143);
			expect(isAlive(inner)).toBe(false);
		},
		20_000,
	);
});

describe("root test script", () => {
	/** Scripts of the root package. */
	const scripts = JSON.parse(
		readFileSync(join(root, "package.json"), "utf8"),
	).scripts;

	it("runs two groups at the same time through the wrapper", () => {
		expect(scripts.test).toBe(
			"bun tooling/keep-awake.ts bun run --parallel test:worker test:packages",
		);
	});

	it("runs the Worker tests as one group", () => {
		expect(scripts["test:worker"]).toBe(
			"bun run --filter '@vaultwire/worker' test",
		);
	});

	it("runs each other workspace in sequence, without the Worker", () => {
		expect(scripts["test:packages"]).toBe(
			"bun run --sequential --filter '@vaultwire/*' --filter '!@vaultwire/worker' test",
		);
	});
});
