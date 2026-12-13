import { spawnSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearLive, livePid, markLive, processAlive } from "@memory-pi/live";
import type { MemoryRuntime } from "@vaultwire/memory-core";
import { afterEach, describe, expect, it } from "vitest";

/** Session key in the Pi key shape. */
const KEY = `pi-${"a".repeat(32)}`;

/** Temporary folders that each test removes after it ends. */
const cleanup: string[] = [];

afterEach(async () => {
	for (const path of cleanup.splice(0))
		await rm(path, { recursive: true, force: true });
});

/** Runtime with only temporary directories, which the liveness files need. */
async function runtime(): Promise<MemoryRuntime> {
	const home = await mkdtemp(join(tmpdir(), "vw-memory-pi-live-"));
	cleanup.push(home);
	return {
		directories: { config: join(home, "config"), state: join(home, "state") },
	} as MemoryRuntime;
}

describe("liveness files", () => {
	it("writes a user-only file, reads its process ID and removes it", async () => {
		const memory = await runtime();
		expect(await livePid(memory, KEY)).toBeUndefined();
		await markLive(memory, KEY, 1234);
		expect(await livePid(memory, KEY)).toBe(1234);
		const file = await stat(
			join(memory.directories.state, "pi-live", `${KEY}.pid`),
		);
		expect(file.mode & 0o777).toBe(0o600);
		const folder = await stat(join(memory.directories.state, "pi-live"));
		expect(folder.mode & 0o777).toBe(0o700);
		await clearLive(memory, KEY);
		await clearLive(memory, KEY);
		expect(await livePid(memory, KEY)).toBeUndefined();
	});

	it("refuses a key outside the Pi key shape", async () => {
		const memory = await runtime();
		await expect(markLive(memory, "../x", 1)).rejects.toThrow();
		await expect(livePid(memory, "claude-1")).rejects.toThrow();
	});

	it("tells a live process from an ended one", () => {
		expect(processAlive(process.pid)).toBe(true);
		const child = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
		expect(child.pid).toBeGreaterThan(0);
		expect(processAlive(child.pid ?? 0)).toBe(false);
	});
});
