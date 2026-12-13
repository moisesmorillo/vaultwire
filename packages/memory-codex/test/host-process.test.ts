import { createHash } from "node:crypto";
import {
	findCodexProcess,
	type ProcessRow,
	type ProcessRowReader,
	parseProcessRow,
	readProcessRow,
	threadSessionKey,
} from "@memory-codex/host-process";
import { isSessionKey } from "@vaultwire/memory-core";
import { describe, expect, it } from "vitest";

/** Fixture process tree: Codex 500 above a shell 600 above a hook 700. */
const ROWS: Record<number, ProcessRow> = {
	400: { ppid: 1, name: "zsh" },
	500: { ppid: 400, name: "codex", startedAt: 1_000 },
	600: { ppid: 500, name: "sh" },
	700: { ppid: 600, name: "node" },
	10: { ppid: 11, name: "a" },
	11: { ppid: 10, name: "b" },
};

/** Reader over {@link ROWS} that records each PID that it reads. */
function reader(seen: number[] = []): ProcessRowReader {
	return async (pid) => {
		seen.push(pid);
		return ROWS[pid];
	};
}

describe("parseProcessRow", () => {
	it("keeps the parent, the base name and the start time", () => {
		expect(
			parseProcessRow("  400     10:00 /opt/homebrew/bin/codex\n", 1_000_000),
		).toEqual({ ppid: 400, name: "codex", startedAt: 1_000_000 - 600_000 });
		expect(parseProcessRow("400 1-02:00:00 /bin/zsh", 0)?.startedAt).toBe(
			-(26 * 3_600_000),
		);
		expect(parseProcessRow("", 0)).toBeUndefined();
	});
});

describe("findCodexProcess", () => {
	it("walks only the ancestors up to the nearest codex process", async () => {
		const seen: number[] = [];
		expect(await findCodexProcess(700, reader(seen))).toEqual({
			pid: 500,
			startedAt: 1_000,
		});
		expect(seen).toEqual([700, 600, 500]);
	});

	it("gives undefined without a codex ancestor, on a cycle or on a failed read", async () => {
		expect(await findCodexProcess(400, reader())).toBeUndefined();
		expect(await findCodexProcess(10, reader())).toBeUndefined();
		expect(await findCodexProcess(700, async () => undefined)).toBeUndefined();
	});

	it("reads a real row of this process", async () => {
		const row = await readProcessRow(process.pid);
		expect(row?.ppid).toBe(process.ppid);
	});
});

describe("threadSessionKey", () => {
	it("joins the Codex PID and 16 hex digits of the session ID hash", () => {
		const sessionId = "01a27070-89f7-7832-a0d6-6b45c63c89dd";
		const hash = createHash("sha256")
			.update(sessionId)
			.digest("hex")
			.slice(0, 16);
		const key = threadSessionKey(500, sessionId);
		expect(key).toBe(`codex-500-${hash}`);
		expect(isSessionKey(key)).toBe(true);
		expect(
			threadSessionKey(500, "01a27070-0000-7000-8000-000000000000"),
		).not.toBe(key);
	});
});
