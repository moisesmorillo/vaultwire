import { readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { FlushReport } from "@memory-core/flush";
import {
	MAX_RETRY_REPORTS,
	recordRetryReport,
	takeRetryReport,
} from "@memory-core/retry-report";
import type { MemoryRuntime } from "@memory-core/runtime";
import { testRuntime } from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** PID of the live fixture host process. */
const LIVE_PID = 4242;

/** Key of the current fixture session, in the live host process. */
const CURRENT = `claude-${LIVE_PID}`;

/** Liveness of the fixture host processes. */
const alive = (pid: number) => pid === LIVE_PID;

/** Flush report with `failed` refused entries. */
function failed(count: number): FlushReport {
	return {
		acknowledged: {
			created: 0,
			replaced: 0,
			duplicate: 0,
			retired: 0,
			conflict: 0,
			failed: count,
		},
		pending: { uncertain: 0, deferred: 0 },
		acknowledged_not_deleted: 0,
		unresolved: 0,
	};
}

/** Path of the report store of `runtime`. */
const storePath = (runtime: MemoryRuntime) =>
	join(runtime.directories.state, "retry-reports.json");

describe("retry reports", () => {
	it("adds the counts of one session key and gives them one time", async () => {
		const runtime = await testRuntime();
		await recordRetryReport(runtime, CURRENT, failed(1));
		await recordRetryReport(runtime, CURRENT, { ...failed(2), unresolved: 1 });
		expect(await takeRetryReport(runtime, CURRENT, alive)).toBe(
			"Vaultwire memory, background retry: 3 failed, 1 need owner review.",
		);
		expect(await takeRetryReport(runtime, CURRENT, alive)).toBeUndefined();
	});

	it("stores nothing for entries that only stay staged", async () => {
		const runtime = await testRuntime();
		await recordRetryReport(runtime, CURRENT, {
			...failed(0),
			pending: { uncertain: 1, deferred: 1 },
		});
		await expect(readFile(storePath(runtime))).rejects.toThrow("ENOENT");
	});

	it("gives the report of a stopped session to the next session of the same host only", async () => {
		const runtime = await testRuntime();
		await recordRetryReport(runtime, "claude-4141", failed(1));
		await recordRetryReport(runtime, "codex-4141-0123456789abcdef", failed(5));
		const thread = `codex-${LIVE_PID}-0123456789abcdef`;
		await recordRetryReport(runtime, thread, failed(7));
		expect(await takeRetryReport(runtime, CURRENT, alive)).toBe(
			"Vaultwire memory, background retry: 1 failed.",
		);
		// Another live thread keeps its own report.
		expect(
			await takeRetryReport(
				runtime,
				`codex-${LIVE_PID}-fedcba9876543210`,
				alive,
			),
		).toBe("Vaultwire memory, background retry: 5 failed.");
		expect(await takeRetryReport(runtime, thread, alive)).toBe(
			"Vaultwire memory, background retry: 7 failed.",
		);
	});

	it("loses and repeats no count when reads and writes run together", async () => {
		const runtime = await testRuntime();
		const taken: (string | undefined)[] = [];
		await Promise.all(
			Array.from({ length: 12 }, async () => {
				await recordRetryReport(runtime, CURRENT, failed(1));
				taken.push(await takeRetryReport(runtime, CURRENT, alive));
			}),
		);
		taken.push(await takeRetryReport(runtime, CURRENT, alive));
		const total = taken.reduce(
			(sum, line) => sum + Number(/(\d+) failed/.exec(line ?? "")?.[1] ?? 0),
			0,
		);
		expect(total).toBe(12);
	});

	it("keeps a bounded number of keys and drops the oldest", async () => {
		const runtime = await testRuntime();
		let now = 1_000;
		const clock = { ...runtime, now: () => now };
		for (let index = 0; index <= MAX_RETRY_REPORTS; index += 1) {
			now += 1;
			await recordRetryReport(clock, `claude-${1_000 + index}`, failed(1));
		}
		expect(await takeRetryReport(clock, "claude-1000", () => true)).toBe(
			undefined,
		);
		expect(await takeRetryReport(clock, "claude-1001", () => true)).toContain(
			"1 failed",
		);
	});

	it("replaces a store that it cannot read", async () => {
		const runtime = await testRuntime();
		await recordRetryReport(runtime, CURRENT, failed(1));
		await writeFile(storePath(runtime), "{");
		expect(await takeRetryReport(runtime, CURRENT, alive)).toBeUndefined();
		await recordRetryReport(runtime, CURRENT, failed(2));
		expect(await takeRetryReport(runtime, CURRENT, alive)).toContain(
			"2 failed",
		);
	});

	it("gives nothing soon when another process holds the store, and keeps the report", async () => {
		const runtime = await testRuntime();
		await recordRetryReport(runtime, CURRENT, failed(1));
		const lock = `${storePath(runtime)}.lock`;
		const owner = { pid: process.pid, host: hostname(), token: "other" };
		await writeFile(lock, JSON.stringify(owner));
		const started = performance.now();
		expect(await takeRetryReport(runtime, CURRENT, alive)).toBeUndefined();
		// The default lock wait is 2 s, which is longer than the recall deadline.
		expect(performance.now() - started).toBeLessThan(1_200);
		await writeFile(lock, JSON.stringify({ ...owner, pid: 999_999_999 }));
		expect(await takeRetryReport(runtime, CURRENT, alive)).toContain(
			"1 failed",
		);
	});
});
