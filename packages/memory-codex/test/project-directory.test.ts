import { readdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	listProcessRecords,
	MAX_PRUNED_RECORDS,
	pruneProjectRecords,
	readProjectRecord,
	writeProjectRecord,
} from "@memory-codex/project-directory";
import { testRuntime } from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Host session ID of the fixture thread. */
const SID = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** Folder of the records of `runtime`. */
const folder = (runtime: Awaited<ReturnType<typeof testRuntime>>) =>
	join(runtime.directories.state, "codex", "projects");

describe("project records", () => {
	it("stores the directory and the inherited flag for one host session, mode 0600", async () => {
		const runtime = await testRuntime();
		await writeProjectRecord(runtime, "codex-500-aaaa", {
			host_session_id: SID,
			cwd: "/work/repo",
			inherited: false,
		});
		expect(await readProjectRecord(runtime, "codex-500-aaaa", SID)).toEqual({
			host_session_id: SID,
			cwd: "/work/repo",
			inherited: false,
		});
		expect(
			await readProjectRecord(
				runtime,
				"codex-500-aaaa",
				"01a27070-0000-7000-8000-000000000000",
			),
		).toBeUndefined();
		const info = await stat(join(folder(runtime), "codex-500-aaaa.json"));
		expect(info.mode & 0o777).toBe(0o600);
		expect((await stat(folder(runtime))).mode & 0o777).toBe(0o700);
	});

	it("refuses a key that the core session key check refuses", async () => {
		const runtime = await testRuntime();
		await expect(
			writeProjectRecord(runtime, "../x", {
				host_session_id: SID,
				cwd: "/w",
				inherited: false,
			}),
		).rejects.toThrow();
		expect(await readProjectRecord(runtime, "../x", SID)).toBeUndefined();
	});

	it("lists the records of one Codex process with their write times", async () => {
		const runtime = await testRuntime();
		for (const key of ["codex-500-aaaa", "codex-500-bbbb", "codex-5000-cccc"])
			await writeProjectRecord(runtime, key, {
				host_session_id: SID,
				cwd: "/w",
				inherited: false,
			});
		const listed = await listProcessRecords(runtime, 500);
		expect(listed.map((record) => record.key).sort()).toEqual([
			"codex-500-aaaa",
			"codex-500-bbbb",
		]);
		for (const record of listed) expect(record.writtenAt).toBeGreaterThan(0);
	});

	it("removes records of dead Codex processes, a bounded number per run", async () => {
		const runtime = await testRuntime();
		const directory = folder(runtime);
		// The live record sorts after the dead ones, so the first run checks only dead records.
		await writeProjectRecord(runtime, "codex-9-live", {
			host_session_id: SID,
			cwd: "/w",
			inherited: false,
		});
		for (let index = 0; index < MAX_PRUNED_RECORDS + 5; index += 1)
			await writeFile(
				join(directory, `codex-${100_000 + index}-dead.json`),
				"{}",
			);
		await writeFile(join(directory, "not-a-record.txt"), "x");
		/** Liveness check: only the fixture PID 9 runs. */
		const alive = (pid: number) => pid === 9;
		await pruneProjectRecords(runtime, alive);
		const after = await readdir(directory);
		expect(after).toContain("codex-9-live.json");
		expect(after).toContain("not-a-record.txt");
		expect(after.filter((name) => name.includes("-dead")).length).toBe(5);
		await pruneProjectRecords(runtime, alive);
		expect(
			(await readdir(directory)).filter((name) => name.includes("-dead")),
		).toEqual([]);
	});

	it("keeps a record of a live process even when it is old", async () => {
		const runtime = await testRuntime();
		await writeProjectRecord(runtime, `codex-${process.pid}-old`, {
			host_session_id: SID,
			cwd: "/w",
			inherited: false,
		});
		const path = join(folder(runtime), `codex-${process.pid}-old.json`);
		await utimes(path, 0, 0);
		await pruneProjectRecords(runtime, () => true);
		expect(
			(await readdir(folder(runtime))).filter((name) => name.endsWith(".json")),
		).toEqual([`codex-${process.pid}-old.json`]);
	});
});
