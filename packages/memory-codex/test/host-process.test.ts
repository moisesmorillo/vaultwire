import {
	codexAncestor,
	hookSessionKey,
	parseProcessTable,
	serverSessionKey,
} from "@memory-codex/host-process";
import { describe, expect, it } from "vitest";

/** Process table text: the Codex process 500, a shell 600 and a hook or server 700. */
const TABLE = [
	"  1     0 10-00:00:00 /sbin/launchd",
	"400     1    01:00:00 /bin/zsh",
	"500   400       10:00 /opt/homebrew/bin/codex",
	"600   500       00:05 /bin/sh",
	"700   600       00:01 /usr/local/bin/node",
	"800   500       09:00 /usr/local/bin/node",
].join("\n");

/** Reader that returns `TABLE`. */
const read = async () => TABLE;

describe("parseProcessTable", () => {
	it("keeps the parent, the base name and the start time", () => {
		const table = parseProcessTable(TABLE, 1_000_000);
		expect(table.get(500)).toEqual({
			ppid: 400,
			name: "codex",
			startedAt: 1_000_000 - 600_000,
		});
		expect(table.get(1)?.name).toBe("launchd");
	});
});

describe("codexAncestor", () => {
	it("finds the nearest codex process above a hook, past the shell", () => {
		expect(codexAncestor(parseProcessTable(TABLE), 700)).toBe(500);
		expect(codexAncestor(parseProcessTable(TABLE), 800)).toBe(500);
	});

	it("gives undefined without a codex ancestor or on a cycle", () => {
		expect(codexAncestor(parseProcessTable(TABLE), 400)).toBeUndefined();
		const cycle = parseProcessTable("10 11 00:01 a\n11 10 00:01 b");
		expect(codexAncestor(cycle, 10)).toBeUndefined();
	});
});

describe("hookSessionKey", () => {
	it("gives codex-<PID> of the nearest codex process", async () => {
		expect(await hookSessionKey(700, read)).toEqual({
			ok: true,
			key: "codex-500",
		});
	});

	it("reads the table twice, then gives process_table", async () => {
		let calls = 0;
		/** Reader that always fails and counts its calls. */
		const failing = async () => {
			calls += 1;
			return undefined;
		};
		expect(await hookSessionKey(700, failing)).toEqual({
			ok: false,
			reason: "process_table",
		});
		expect(calls).toBe(2);
	});

	it("gives codex_process without a codex ancestor", async () => {
		expect(await hookSessionKey(400, read)).toEqual({
			ok: false,
			reason: "codex_process",
		});
	});
});

describe("serverSessionKey", () => {
	const now = 1_000_000;

	it("takes the codex parent when a hook wrote its state after the process started", async () => {
		const result = await serverSessionKey(
			800,
			read,
			async (key) => (key === "codex-500" ? now - 1_000 : undefined),
			now,
		);
		expect(result).toEqual({ ok: true, key: "codex-500" });
	});

	it("refuses a state file older than the codex process (PID reuse)", async () => {
		const result = await serverSessionKey(
			800,
			read,
			async () => now - 3_600_000,
			now,
		);
		expect(result).toEqual({ ok: false, reason: "session_file" });
	});

	it("gives session_file when no hook wrote a state yet", async () => {
		expect(
			await serverSessionKey(800, read, async () => undefined, now),
		).toEqual({ ok: false, reason: "session_file" });
	});

	it("gives codex_process without a codex ancestor", async () => {
		expect(await serverSessionKey(400, read, async () => now, now)).toEqual({
			ok: false,
			reason: "codex_process",
		});
	});
});
