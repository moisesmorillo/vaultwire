import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ROLLOUT_TAIL_BYTES,
	readCommandExitCode,
} from "@memory-codex/rollout-exit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** Tool use ID of the command under test. */
const ID = "exec-17a9c28f-d769-44ad-8e7d-4bdc46c4eff8";

/** One rollout `item_completed` line in the shape that Codex 0.175.0 wrote in the probe. */
function itemLine(id: string, exitCode: unknown, extra = ""): string {
	return JSON.stringify({
		timestamp: "2026-12-13T17:25:59.294Z",
		type: "event_msg",
		payload: {
			type: "item_completed",
			item: {
				type: "CommandExecution",
				id,
				command: ["/bin/zsh", "-lc", "true"],
				status: exitCode === 0 ? "completed" : "failed",
				aggregated_output: extra,
				exit_code: exitCode,
			},
		},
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

/** Write a rollout file in the sessions directory and return its path. */
function rollout(lines: string[], name = "rollout-a.jsonl"): string {
	const path = join(sessions, name);
	writeFileSync(path, `${lines.join("\n")}\n`);
	return path;
}

describe("readCommandExitCode", () => {
	it("gives the exit code of the matching command", async () => {
		const path = rollout([
			itemLine("exec-other", 1),
			itemLine(ID, 0),
			JSON.stringify({ type: "response_item", payload: { text: ID } }),
		]);
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: path,
				toolUseId: ID,
			}),
		).toBe(0);
		const failed = rollout([itemLine(ID, 1)], "rollout-b.jsonl");
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: failed,
				toolUseId: ID,
			}),
		).toBe(1);
	});

	it("refuses a path outside the sessions directory", async () => {
		const outside = join(codexHome, "rollout.jsonl");
		writeFileSync(outside, `${itemLine(ID, 0)}\n`);
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: outside,
				toolUseId: ID,
			}),
		).toBeUndefined();
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: join(sessions, "..", "..", "..", "rollout.jsonl"),
				toolUseId: ID,
			}),
		).toBeUndefined();
	});

	it("refuses a symlink in sessions that points outside", async () => {
		const outside = join(root, "elsewhere.jsonl");
		writeFileSync(outside, `${itemLine(ID, 0)}\n`);
		const link = join(sessions, "rollout-link.jsonl");
		symlinkSync(outside, link);
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: link,
				toolUseId: ID,
			}),
		).toBeUndefined();
	});

	it("accepts a Codex home that is itself a symlink", async () => {
		const linkedHome = join(root, "linked-home");
		symlinkSync(codexHome, linkedHome);
		const path = rollout([itemLine(ID, 0)]);
		expect(
			await readCommandExitCode({
				codexHome: linkedHome,
				transcriptPath: path,
				toolUseId: ID,
			}),
		).toBe(0);
	});

	it("reads only the last 256 KB of a large file", async () => {
		const filler = "x".repeat(1024);
		const padding = Array.from({ length: 400 }, (_, index) =>
			JSON.stringify({ type: "event_msg", payload: { index, filler } }),
		);
		const early = rollout([itemLine(ID, 0), ...padding], "rollout-early.jsonl");
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: early,
				toolUseId: ID,
			}),
		).toBeUndefined();
		const late = rollout([...padding, itemLine(ID, 1)], "rollout-late.jsonl");
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: late,
				toolUseId: ID,
			}),
		).toBe(1);
		expect(ROLLOUT_TAIL_BYTES).toBe(256 * 1024);
	});

	it("gives undefined for a missing ID, a missing file or a non-integer exit code", async () => {
		const path = rollout([itemLine("exec-other", 0)]);
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: path,
				toolUseId: ID,
			}),
		).toBeUndefined();
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: join(sessions, "absent.jsonl"),
				toolUseId: ID,
			}),
		).toBeUndefined();
		for (const [index, value] of [null, "0", 0.5, undefined].entries()) {
			const bad = rollout([itemLine(ID, value)], `rollout-bad-${index}.jsonl`);
			expect(
				await readCommandExitCode({
					codexHome,
					transcriptPath: bad,
					toolUseId: ID,
				}),
			).toBeUndefined();
		}
	});

	it("fails closed on two matching lines with different exit codes", async () => {
		const path = rollout([itemLine(ID, 0), itemLine(ID, 1)]);
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: path,
				toolUseId: ID,
			}),
		).toBeUndefined();
	});

	it("ignores a line where the ID only appears in other text", async () => {
		const path = rollout([
			JSON.stringify({
				type: "event_msg",
				payload: {
					type: "item_completed",
					item: { type: "AgentMessage", id: "msg-1", text: ID, exit_code: 0 },
				},
			}),
		]);
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: path,
				toolUseId: ID,
			}),
		).toBeUndefined();
	});

	it("refuses a directory path", async () => {
		expect(
			await readCommandExitCode({
				codexHome,
				transcriptPath: sessions,
				toolUseId: ID,
			}),
		).toBeUndefined();
	});
});
