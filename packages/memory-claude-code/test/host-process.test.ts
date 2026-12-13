import {
	claudeAncestor,
	hookSessionKey,
	parseProcessTable,
	serverSessionKey,
} from "@memory-claude-code/host-process";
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
	/** Session file check that knows only the keys in `keys`. */
	const files =
		(...keys: string[]) =>
		async (key: string) =>
			keys.includes(key);

	it("takes the nearest ancestor that has a session state file", async () => {
		expect(
			await serverSessionKey(810, async () => TABLE, files("claude-500")),
		).toEqual({ ok: true, key: "claude-500" });
		expect(
			await serverSessionKey(
				810,
				async () => TABLE,
				files("claude-500", "claude-800"),
			),
		).toEqual({ ok: true, key: "claude-800" });
	});

	it("falls back to the nearest claude process, and ignores CLAUDE_PID", async () => {
		expect(await serverSessionKey(810, async () => TABLE, files())).toEqual({
			ok: true,
			key: "claude-600",
		});
	});

	it("names a missing process table", async () => {
		expect(await serverSessionKey(810, async () => undefined, files())).toEqual(
			{ ok: false, reason: "process_table" },
		);
	});
});
