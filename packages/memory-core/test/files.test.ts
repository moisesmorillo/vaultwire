import { spawnSync } from "node:child_process";
import { mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import {
	ensurePrivateDirectory,
	MemoryStoreError,
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import { tempDir } from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/** Shape of the JSON fixture file. */
const Shape = z.object({ value: z.number() }).strict();

describe("private files", () => {
	it("creates directories with mode 0700 and files with mode 0600", async () => {
		const root = await tempDir();
		const directory = join(root, "a", "b");
		await ensurePrivateDirectory(directory);
		expect((await stat(directory)).mode & 0o777).toBe(0o700);
		const file = join(directory, "data.json");
		await writePrivateJson(file, { value: 1 });
		expect((await stat(file)).mode & 0o777).toBe(0o600);
		expect(await readPrivateJson(file, Shape)).toEqual({ value: 1 });
	});

	it("tightens an existing directory to 0700", async () => {
		const root = await tempDir();
		const directory = join(root, "open");
		await mkdir(directory, { mode: 0o755 });
		await ensurePrivateDirectory(directory);
		expect((await stat(directory)).mode & 0o777).toBe(0o700);
	});

	it("returns undefined for a missing file and refuses a corrupt one", async () => {
		const root = await tempDir();
		expect(
			await readPrivateJson(join(root, "none.json"), Shape),
		).toBeUndefined();
		await writeFile(join(root, "bad.json"), "{", { mode: 0o600 });
		await expect(
			readPrivateJson(join(root, "bad.json"), Shape),
		).rejects.toBeInstanceOf(MemoryStoreError);
		await writeFile(join(root, "shape.json"), '{"value":"x"}', { mode: 0o600 });
		await expect(
			readPrivateJson(join(root, "shape.json"), Shape),
		).rejects.toBeInstanceOf(MemoryStoreError);
	});

	it("refuses a symbolic link in place of a store directory or file", async () => {
		const root = await tempDir();
		const target = join(root, "target");
		await mkdir(target);
		await symlink(target, join(root, "link"));
		await expect(
			ensurePrivateDirectory(join(root, "link")),
		).rejects.toBeInstanceOf(MemoryStoreError);
		await writeFile(join(target, "real.json"), '{"value":1}');
		await symlink(join(target, "real.json"), join(target, "alias.json"));
		await expect(
			readPrivateJson(join(target, "alias.json"), Shape),
		).rejects.toBeInstanceOf(MemoryStoreError);
	});

	it("replaces a file whole, so a reader never sees a partial write", async () => {
		const root = await tempDir();
		const file = join(root, "data.json");
		await writePrivateJson(file, { value: 1 });
		await writePrivateJson(file, { value: 2 });
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ value: 2 });
	});

	it("runs locked sections one at a time", async () => {
		const root = await tempDir();
		const lock = join(root, "store.lock");
		const order: string[] = [];
		await Promise.all(
			["a", "b", "c"].map((name) =>
				withFileLock(lock, async () => {
					order.push(`${name}:start`);
					await new Promise((resolve) => setTimeout(resolve, 15));
					order.push(`${name}:end`);
				}),
			),
		);
		for (let index = 0; index < order.length; index += 2)
			expect(order[index]?.split(":")[0]).toBe(order[index + 1]?.split(":")[0]);
	});

	it("removes a stale lock and fails on a live lock after the timeout", async () => {
		const root = await tempDir();
		const lock = join(root, "store.lock");
		await writeFile(lock, "old");
		const old = new Date(Date.now() - 60_000);
		const { utimes } = await import("node:fs/promises");
		await utimes(lock, old, old);
		expect(await withFileLock(lock, async () => 5)).toBe(5);
		await writeFile(lock, "live");
		await expect(
			withFileLock(lock, async () => 6, { timeoutMs: 50 }),
		).rejects.toBeInstanceOf(MemoryStoreError);
	});

	it("breaks the lock of a process that no longer runs at once", async () => {
		const root = await tempDir();
		const lock = join(root, "store.lock");
		const dead = spawnSync(process.execPath, ["-e", ""]).pid;
		await writeFile(
			lock,
			JSON.stringify({ pid: dead, host: hostname(), token: "killed-hook" }),
		);
		const started = performance.now();
		expect(await withFileLock(lock, async () => 7, { timeoutMs: 3_000 })).toBe(
			7,
		);
		// The lock of a dead process breaks at once. A wait for the fresh lock runs to the 3 s
		// timeout and rejects. The 1 s bound leaves room for runner noise.
		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("never deletes a lock that another holder took", async () => {
		const root = await tempDir();
		const lock = join(root, "store.lock");
		const other = JSON.stringify({
			pid: process.pid,
			host: hostname(),
			token: "other-holder",
		});
		await withFileLock(lock, async () => {
			await writeFile(lock, other);
		});
		expect(await readFile(lock, "utf8")).toBe(other);
	});

	it("keeps a held lock fresh, so a long holder is never broken as stale", async () => {
		const root = await tempDir();
		const lock = join(root, "store.lock");
		const order: string[] = [];
		await Promise.all(
			["a", "b"].map((name) =>
				withFileLock(
					lock,
					async () => {
						order.push(`${name}:start`);
						await new Promise((resolve) => setTimeout(resolve, 250));
						order.push(`${name}:end`);
					},
					{ staleMs: 80, timeoutMs: 2_000 },
				),
			),
		);
		expect(order[0]?.split(":")[0]).toBe(order[1]?.split(":")[0]);
	});

	it("stops the wait when the signal aborts", async () => {
		const root = await tempDir();
		const lock = join(root, "store.lock");
		await writeFile(
			lock,
			JSON.stringify({ pid: process.pid, host: hostname(), token: "live" }),
		);
		const started = performance.now();
		await expect(
			withFileLock(lock, async () => 8, {
				timeoutMs: 5_000,
				signal: AbortSignal.timeout(50),
			}),
		).rejects.toBeInstanceOf(MemoryStoreError);
		// The signal aborts after 50 ms. Without it the wait runs to the 5 s timeout. The 2 s
		// bound leaves room for runner noise and stays far below that timeout.
		expect(performance.now() - started).toBeLessThan(2_000);
	});
});
