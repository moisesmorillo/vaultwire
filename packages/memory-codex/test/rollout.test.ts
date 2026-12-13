import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ROLLOUT_SCAN_BYTES,
	readCommandExitCode,
	rolloutInheritance,
} from "@memory-codex/rollout";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** Codex session ID of the fixture rollout. */
const SID = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** Current turn ID. */
const TURN = "01a27070-8f51-7021-993c-f5daccfde345";

/** Tool use ID of the command under test. */
const ID = "exec-17a9c28f-d769-44ad-8e7d-4bdc46c4eff8";

/** One `item_completed` line of a command, in the Codex 0.175.0 shape. */
function itemLine(id: string, exitCode: unknown): string {
	return JSON.stringify({
		type: "event_msg",
		payload: {
			type: "item_completed",
			item: { type: "CommandExecution", id, exit_code: exitCode },
		},
	});
}

/** The `session_meta` first line, with an optional fork parent. */
function metaLine(id: string, forkedFrom?: string): string {
	return JSON.stringify({
		type: "session_meta",
		payload: {
			id,
			...(forkedFrom ? { forked_from_id: forkedFrom } : {}),
			base_instructions: "x".repeat(20_000),
		},
	});
}

/** One `task_started` line of `turn`. */
function taskLine(turn: string): string {
	return JSON.stringify({
		type: "event_msg",
		payload: { type: "task_started", turn_attribution: { turn_id: turn } },
	});
}

let root: string;
let codexHome: string;
let sessions: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "memory-codex-rollout-"));
	codexHome = join(root, "codex-home");
	sessions = join(codexHome, "sessions", "2026", "12", "13");
	mkdirSync(sessions, { recursive: true });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** Write a rollout of `sessionId` with `lines` and return its path. */
function rollout(lines: string[], sessionId = SID, tag = "a"): string {
	const path = join(
		sessions,
		`rollout-2026-12-13T12-25-54-${tag}-${sessionId}.jsonl`,
	);
	writeFileSync(path, `${lines.join("\n")}\n`);
	return path;
}

/** Exit code query of `path` for {@link ID} in {@link SID}. */
const query = (path: string, sessionId = SID) => ({
	codexHome,
	transcriptPath: path,
	sessionId,
	toolUseId: ID,
});

describe("readCommandExitCode", () => {
	it("gives the exit code of the matching command", async () => {
		const path = rollout([
			metaLine(SID),
			itemLine("exec-other", 1),
			itemLine(ID, 0),
			JSON.stringify({ type: "response_item", payload: { text: ID } }),
		]);
		expect(await readCommandExitCode(query(path))).toBe(0);
		const failed = rollout([itemLine(ID, 1)], SID, "b");
		expect(await readCommandExitCode(query(failed))).toBe(1);
	});

	it("refuses a rollout of another session", async () => {
		const other = "01a27070-0000-7000-8000-000000000000";
		const path = rollout([itemLine(ID, 0)], other);
		expect(await readCommandExitCode(query(path))).toBeUndefined();
		expect(await readCommandExitCode(query(path, other))).toBe(0);
	});

	it("refuses a path outside the sessions directory", async () => {
		const outside = join(codexHome, `rollout-${SID}.jsonl`);
		writeFileSync(outside, `${itemLine(ID, 0)}\n`);
		expect(await readCommandExitCode(query(outside))).toBeUndefined();
	});

	it("refuses a symlink in sessions that points outside", async () => {
		const outside = join(root, `elsewhere-${SID}.jsonl`);
		writeFileSync(outside, `${itemLine(ID, 0)}\n`);
		const link = join(sessions, `rollout-link-${SID}.jsonl`);
		symlinkSync(outside, link);
		expect(await readCommandExitCode(query(link))).toBeUndefined();
	});

	it("accepts a Codex home that is itself a symlink", async () => {
		const linked = join(root, "linked-home");
		symlinkSync(codexHome, linked);
		const path = rollout([itemLine(ID, 0)]);
		expect(
			await readCommandExitCode({ ...query(path), codexHome: linked }),
		).toBe(0);
	});

	it("refuses a FIFO without a wait", async () => {
		const fifo = join(sessions, `rollout-fifo-${SID}.jsonl`);
		execFileSync("mkfifo", [fifo]);
		const started = Date.now();
		expect(await readCommandExitCode(query(fifo))).toBeUndefined();
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	it("ignores a partial last line", async () => {
		const path = rollout([itemLine(ID, 0)]);
		appendFileSync(path, itemLine(ID, 1).slice(0, -5));
		expect(await readCommandExitCode(query(path))).toBe(0);
		const only = join(sessions, `rollout-partial-${SID}.jsonl`);
		writeFileSync(only, itemLine(ID, 0).slice(0, -5));
		expect(await readCommandExitCode(query(only))).toBeUndefined();
	});

	it("scans back in chunks up to the limit, across chunk edges", async () => {
		const filler = "x".repeat(1024);
		/** `count` rollout lines of about 1 KiB each, with no tool use ID. */
		const padding = (count: number) =>
			Array.from({ length: count }, (_, index) =>
				JSON.stringify({ type: "event_msg", payload: { index, filler } }),
			);
		const within = rollout([itemLine(ID, 1), ...padding(2_000)], SID, "w");
		expect(await readCommandExitCode(query(within))).toBe(1);
		const beyond = rollout([itemLine(ID, 1), ...padding(4_300)], SID, "x");
		expect(await readCommandExitCode(query(beyond))).toBeUndefined();
		expect(ROLLOUT_SCAN_BYTES).toBe(4 * 1024 * 1024);
	});

	it("joins a matching line that crosses the edge of a read window", async () => {
		// The window edge falls 20 bytes before the end of the item line.
		const filler = "y".repeat(64 * 1024 - 20);
		const path = rollout([metaLine(SID), itemLine(ID, 1), filler], SID, "edge");
		expect(await readCommandExitCode(query(path))).toBe(1);
	});

	it("gives undefined for a missing ID, a missing file or a non-integer exit code", async () => {
		expect(
			await readCommandExitCode(query(rollout([itemLine("exec-other", 0)]))),
		).toBeUndefined();
		expect(
			await readCommandExitCode(
				query(join(sessions, `rollout-none-${SID}.jsonl`)),
			),
		).toBeUndefined();
		for (const [index, value] of [null, "0", 0.5, undefined].entries())
			expect(
				await readCommandExitCode(
					query(rollout([itemLine(ID, value)], SID, `bad${index}`)),
				),
			).toBeUndefined();
	});

	it("fails closed on two matching lines with different exit codes", async () => {
		const path = rollout([itemLine(ID, 0), itemLine(ID, 1)]);
		expect(await readCommandExitCode(query(path))).toBeUndefined();
	});

	it("ignores a line where the ID only appears in other text", async () => {
		const path = rollout([
			JSON.stringify({
				payload: {
					type: "item_completed",
					item: { type: "AgentMessage", id: "msg-1", text: ID, exit_code: 0 },
				},
			}),
		]);
		expect(await readCommandExitCode(query(path))).toBeUndefined();
	});
});

describe("rolloutInheritance", () => {
	/** Inheritance query of `path` for the current turn. */
	const inherits = (path: string | undefined) =>
		rolloutInheritance({
			codexHome,
			transcriptPath: path,
			sessionId: SID,
			turnId: TURN,
		});

	it("gives no cause for a new session with only the current turn", async () => {
		expect(await inherits(rollout([metaLine(SID)]))).toBeUndefined();
		expect(
			await inherits(rollout([metaLine(SID), taskLine(TURN)], SID, "b")),
		).toBeUndefined();
	});

	it("names a fork", async () => {
		const path = rollout([
			metaLine(SID, "01a270e7-9402-7812-85d1-99c1da3d94be"),
		]);
		expect(await inherits(path)).toBe("forked");
	});

	it("names earlier turns for a resume with an earlier turn", async () => {
		const path = rollout([
			metaLine(SID),
			taskLine("01a27070-0000-7000-8000-00000000aaaa"),
			itemLine("exec-old", 0),
			taskLine(TURN),
		]);
		expect(await inherits(path)).toBe("earlier_turns");
	});

	it("fails closed without a transcript, for another session or an unreadable file", async () => {
		expect(await inherits(undefined)).toBe("no_rollout");
		expect(
			await inherits(
				rollout([metaLine("01a27070-0000-7000-8000-000000000000")], SID, "c"),
			),
		).toBe("unverified");
		expect(await inherits(join(sessions, `rollout-none-${SID}.jsonl`))).toBe(
			"unverified",
		);
		const fifo = join(sessions, `rollout-fifo-${SID}.jsonl`);
		execFileSync("mkfifo", [fifo]);
		expect(await inherits(fifo)).toBe("unverified");
	});
});
