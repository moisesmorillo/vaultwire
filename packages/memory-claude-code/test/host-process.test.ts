import { utimes } from "node:fs/promises";
import { join } from "node:path";
import {
	hostMarkedAt,
	hostMarkerDirectory,
	markHost,
} from "@memory-claude-code/host-marker";
import {
	claudeAncestor,
	createServerKeys,
	hookSessionKey,
	parseProcessTable,
	serverSessionKey,
} from "@memory-claude-code/host-process";
import { testRuntime } from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Process table text in the `ps -A -o pid=,ppid=,comm=` format. */
const TABLE = [
	"    1     0 /sbin/launchd",
	"  500     1 /bin/zsh",
	"  600   500 /Users/me/.local/bin/claude",
	"  700   600 /bin/sh",
	"  710   700 /opt/homebrew/bin/node",
	"  800   600 /Applications/Some App/node shim",
	"  810   800 node",
	"  900   710 claude",
	"  910   900 node",
].join("\n");

describe("parseProcessTable", () => {
	it("reads the PID, the parent PID and the command, with spaces in the path", () => {
		const table = parseProcessTable(TABLE);
		expect(table.get(600)).toEqual({ ppid: 500, name: "claude" });
		expect(table.get(800)).toEqual({ ppid: 600, name: "node shim" });
	});

	it("reads the elapsed time column as a start time when it is present", () => {
		const table = parseProcessTable(
			"  600   500 1-02:03:04 /Users/me/.local/bin/claude\n  700 600 05:06 node shim\n",
			1_000_000_000,
		);
		const day = 86_400_000;
		expect(table.get(600)).toEqual({
			ppid: 500,
			name: "claude",
			startedAt: 1_000_000_000 - (day + 2 * 3_600_000 + 3 * 60_000 + 4_000),
		});
		expect(table.get(700)).toEqual({
			ppid: 600,
			name: "node shim",
			startedAt: 1_000_000_000 - (5 * 60_000 + 6_000),
		});
	});

	it("skips lines that are not a process row", () => {
		expect(parseProcessTable("garbage\n\n  12 x\n").size).toBe(0);
	});
});

describe("claudeAncestor", () => {
	const table = parseProcessTable(TABLE);

	it("finds the Claude Code process above a hook shell", () => {
		expect(claudeAncestor(table, 710)).toBe(600);
	});

	it("finds the Claude Code process above a node shim of the MCP server", () => {
		expect(claudeAncestor(table, 810)).toBe(600);
	});

	it("finds the nearest Claude Code process in a nested session", () => {
		expect(claudeAncestor(table, 910)).toBe(900);
	});

	it("never returns the process itself, and is absent without a claude ancestor", () => {
		expect(claudeAncestor(table, 600)).toBeUndefined();
		expect(claudeAncestor(table, 500)).toBeUndefined();
		expect(claudeAncestor(table, 4242)).toBeUndefined();
	});

	it("stops on a cycle in a broken table", () => {
		const cycle = parseProcessTable("  10 20 node\n  20 10 node\n");
		expect(claudeAncestor(cycle, 10)).toBeUndefined();
	});
});

describe("hookSessionKey", () => {
	it("prefers CLAUDE_PID when it is an ancestor of the hook process", async () => {
		expect(
			await hookSessionKey(710, { CLAUDE_PID: "500" }, async () => TABLE),
		).toEqual({ ok: true, key: "claude-500" });
	});

	it("falls back to the nearest claude process when CLAUDE_PID is absent or no ancestor", async () => {
		for (const env of [{}, { CLAUDE_PID: "800" }, { CLAUDE_PID: "x" }])
			expect(await hookSessionKey(710, env, async () => TABLE)).toEqual({
				ok: true,
				key: "claude-600",
			});
	});

	it("reads the process table a second time after one failure", async () => {
		let reads = 0;
		/** Reader that fails on its first call only. */
		const flaky = async () => {
			reads += 1;
			return reads === 1 ? undefined : TABLE;
		};
		expect(await hookSessionKey(710, {}, flaky)).toEqual({
			ok: true,
			key: "claude-600",
		});
		expect(reads).toBe(2);
	});

	it("names why no key exists: no process table, or no Claude Code process", async () => {
		expect(await hookSessionKey(710, {}, async () => undefined)).toEqual({
			ok: false,
			reason: "process_table",
		});
		expect(await hookSessionKey(500, {}, async () => TABLE)).toEqual({
			ok: false,
			reason: "claude_process",
		});
	});
});

describe("serverSessionKey", () => {
	/** Fixed clock of these cases, in epoch milliseconds. */
	const NOW = 2_000_000_000;

	/** Session file times that know only the keys in `times`, as offsets from {@link NOW}. */
	const files =
		(times: Record<string, number> = {}) =>
		async (key: string) =>
			key in times ? NOW + (times[key] ?? 0) : undefined;

	/** Key lookup of process 810 in {@link TABLE} with the given file times. */
	const lookup = (times: Record<string, number>, table = TABLE) =>
		serverSessionKey(810, async () => table, files(times), NOW);

	it("takes the nearest ancestor up to the nearest claude process that has a state file", async () => {
		expect(await lookup({ "claude-600": 0 })).toEqual({
			ok: true,
			key: "claude-600",
		});
		expect(await lookup({ "claude-600": 0, "claude-800": 0 })).toEqual({
			ok: true,
			key: "claude-800",
		});
	});

	it("stops the walk at the nearest claude process", async () => {
		expect(await lookup({ "claude-500": 0 })).toEqual({
			ok: false,
			reason: "session_file",
		});
	});

	it("walks past every ancestor when no claude process exists", async () => {
		const table = "  20 1 zsh\n  30 20 bash\n  810 30 node\n";
		expect(await lookup({ "claude-20": 0 }, table)).toEqual({
			ok: true,
			key: "claude-20",
		});
	});

	it("gives no key without a state file, so the server never keeps one", async () => {
		expect(await lookup({})).toEqual({ ok: false, reason: "session_file" });
	});

	it("rejects a state file older than the start of its process", async () => {
		const table = TABLE.replace(
			"  600   500 /Users/me/.local/bin/claude",
			"  600   500 01:00 /Users/me/.local/bin/claude",
		);
		expect(await lookup({ "claude-600": -120_000 }, table)).toEqual({
			ok: false,
			reason: "session_file",
		});
		expect(await lookup({ "claude-600": -10_000 }, table)).toEqual({
			ok: true,
			key: "claude-600",
		});
	});

	it("names a missing process table", async () => {
		expect(
			await serverSessionKey(810, async () => undefined, files(), NOW),
		).toEqual({ ok: false, reason: "process_table" });
	});
});

describe("createServerKeys", () => {
	/** Tree of a host that is not named `claude`, inside an outer Claude Code session. */
	const NESTED =
		"  500 1 10:00 claude\n  700 500 05:00 host\n  810 700 01:00 node\n";

	/** Times of the marker and of the state file by session key, and the read count. */
	function keysFixture(table = NESTED) {
		const marked = new Map<string, number>();
		const written = new Map<string, number>();
		const reads = { count: 0 };
		const keys = createServerKeys({
			pid: 810,
			read: async () => {
				reads.count += 1;
				return table;
			},
			markedAt: async (key) => marked.get(key),
			writtenAt: async (key) => written.get(key),
		});
		return { keys, marked, written, reads };
	}

	it("gives an event the nearest process name, and keeps no key without a marker", async () => {
		const { keys, marked, written } = keysFixture();
		expect(await keys.proved()).toBeUndefined();
		expect(await keys.forEvent()).toBe("claude-500");
		// The event writes the state file of that key. It proves nothing about the host.
		written.set("claude-500", Date.now());
		expect(await keys.forEvent()).toBe("claude-500");
		// The late `SessionStart` hook then names the real host.
		marked.set("claude-700", Date.now());
		expect(await keys.forEvent()).toBe("claude-700");
		expect(await keys.proved()).toBe("claude-700");
	});

	it("keeps the key of a marker and reads no process table again", async () => {
		const { keys, marked, reads } = keysFixture();
		marked.set("claude-700", Date.now());
		expect(await keys.forEvent()).toBe("claude-700");
		expect(await keys.forEvent()).toBe("claude-700");
		expect(await keys.proved()).toBe("claude-700");
		expect(reads.count).toBe(1);
	});

	it("ignores a marker that is older than its process", async () => {
		const { keys, marked } = keysFixture();
		marked.set("claude-700", Date.now() - 60 * 60_000);
		expect(await keys.proved()).toBeUndefined();
	});

	it("ignores the inherited CLAUDE_PID of an outer session", async () => {
		const { keys } = keysFixture(
			"  400 1 20:00 claude\n  500 400 10:00 claude\n  810 500 01:00 node\n",
		);
		const before = process.env.CLAUDE_PID;
		process.env.CLAUDE_PID = "400";
		try {
			expect(await keys.forEvent()).toBe("claude-500");
		} finally {
			if (before === undefined) delete process.env.CLAUDE_PID;
			else process.env.CLAUDE_PID = before;
		}
	});
});

describe("hostMarkedAt", () => {
	it("gives the time of the marker, and each new mark renews it", async () => {
		const runtime = await testRuntime();
		expect(await hostMarkedAt(runtime, "claude-1")).toBeUndefined();
		await markHost(runtime, "claude-1");
		const old = new Date(Date.now() - 60_000);
		await utimes(join(hostMarkerDirectory(runtime), "claude-1"), old, old);
		expect(await hostMarkedAt(runtime, "claude-1")).toBeCloseTo(
			old.getTime(),
			-2,
		);
		await markHost(runtime, "claude-1");
		expect(await hostMarkedAt(runtime, "claude-1")).toBeGreaterThan(
			Date.now() - 30_000,
		);
	});
});
