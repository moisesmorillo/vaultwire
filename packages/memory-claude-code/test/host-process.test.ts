import {
	claudeAncestor,
	hostSessionKey,
	parseProcessTable,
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

describe("hostSessionKey", () => {
	it("is claude-<PID> of the nearest Claude Code ancestor", async () => {
		expect(await hostSessionKey(710, async () => TABLE)).toBe("claude-600");
	});

	it("is absent when the process table cannot be read", async () => {
		expect(await hostSessionKey(710, async () => undefined)).toBeUndefined();
	});
});
