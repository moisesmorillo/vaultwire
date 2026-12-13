import { spawnSync } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	clearLive,
	markLive,
	processAlive,
	readLive,
	removeLive,
} from "@memory-pi/live";
import type { MemoryRuntime } from "@vaultwire/memory-core";
import { afterEach, describe, expect, it } from "vitest";

/** Session key in the Pi key shape. */
const KEY = `pi-${"a".repeat(32)}`;

/** Owner of the fixture runtime. */
const OWNER = { pid: 1234, token: "token-a" };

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

/** Path of the liveness file of {@link KEY} in `memory`. */
function filePath(memory: MemoryRuntime): string {
	return join(memory.directories.state, "pi-live", `${KEY}.pid`);
}

describe("liveness files", () => {
	it("writes a user-only record with key, process and token, and reads it back", async () => {
		const memory = await runtime();
		expect(await readLive(memory, KEY)).toBeUndefined();
		await markLive(memory, KEY, OWNER);
		expect(await readLive(memory, KEY)).toMatchObject({ key: KEY, ...OWNER });
		expect((await stat(filePath(memory))).mode & 0o777).toBe(0o600);
		expect(
			(await stat(join(memory.directories.state, "pi-live"))).mode & 0o777,
		).toBe(0o700);
	});

	it("removes the record only for its own runtime", async () => {
		const memory = await runtime();
		await markLive(memory, KEY, OWNER);
		await clearLive(memory, KEY, { pid: OWNER.pid, token: "token-b" });
		await clearLive(memory, KEY, { pid: 9, token: OWNER.token });
		expect(await readLive(memory, KEY)).toBeDefined();
		await clearLive(memory, KEY, OWNER);
		expect(await readLive(memory, KEY)).toBeUndefined();
		await removeLive(memory, KEY);
	});

	it("reads no record from a symbolic link, a shared file, a wrong key or bad JSON", async () => {
		const memory = await runtime();
		await markLive(memory, KEY, OWNER);
		const path = filePath(memory);
		await chmod(path, 0o644);
		expect(await readLive(memory, KEY)).toBeUndefined();
		await rm(path);
		const target = join(memory.directories.state, "target.json");
		await writeFile(
			target,
			JSON.stringify({ version: 1, key: KEY, ...OWNER }),
			{ mode: 0o600 },
		);
		await symlink(target, path);
		expect(await readLive(memory, KEY)).toBeUndefined();
		await rm(path);
		for (const text of [
			JSON.stringify({ version: 1, key: `pi-${"b".repeat(32)}`, ...OWNER }),
			"not json",
			JSON.stringify({ version: 1, key: KEY, pid: -1, token: "t" }),
		]) {
			await writeFile(path, text, { mode: 0o600 });
			expect(await readLive(memory, KEY)).toBeUndefined();
			await rm(path);
		}
	});

	it("refuses a liveness folder that is a symbolic link", async () => {
		const memory = await runtime();
		const elsewhere = join(memory.directories.state, "elsewhere");
		await mkdir(elsewhere, { recursive: true, mode: 0o700 });
		await symlink(elsewhere, join(memory.directories.state, "pi-live"));
		await expect(markLive(memory, KEY, OWNER)).rejects.toThrow();
	});

	it("refuses a key outside the Pi key shape", async () => {
		const memory = await runtime();
		await expect(markLive(memory, "../x", OWNER)).rejects.toThrow();
		await expect(readLive(memory, "claude-1")).rejects.toThrow();
	});

	it("tells a live process from an ended one", () => {
		expect(processAlive(process.pid)).toBe(true);
		const child = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
		expect(child.pid).toBeGreaterThan(0);
		expect(processAlive(child.pid ?? 0)).toBe(false);
	});
});
