import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CleanupStack,
	codexThreadIds,
	installSignalCleanup,
	removeVerified,
	selectRunRollouts,
	sessionMetaThread,
} from "@worker-tooling/memory-measure/smoke-cleanup";
import { describe, expect, it } from "vitest";

/** Path of a rollout file of `thread` in a synthetic Codex sessions folder. */
const rollout = (thread: string) =>
	`/home/owner/.codex/sessions/2026/12/14/rollout-2026-12-14T04-08-06-${thread}.jsonl`;

describe("rollout selection of one smoke Codex run", () => {
	const ours = "01a273cf-2ba9-7441-bec7-e5851c2eb537";
	const other = "01a273cf-0000-7441-bec7-e5851c2eb999";
	const old = "01a26621-a998-7a62-842f-033a12eae0e2";

	it("keeps only new files of the threads that the run started", () => {
		expect(
			selectRunRollouts({
				before: [rollout(old)],
				after: [rollout(old), rollout(ours), rollout(other)],
				threadIds: [ours],
			}),
		).toEqual([rollout(ours)]);
	});

	it("never selects a file that existed before the run, even of a known thread", () => {
		expect(
			selectRunRollouts({
				before: [rollout(ours)],
				after: [rollout(ours)],
				threadIds: [ours],
			}),
		).toEqual([]);
	});

	it("selects nothing without a thread ID, so a concurrent session of the owner stays", () => {
		expect(
			selectRunRollouts({
				before: [],
				after: [rollout(other)],
				threadIds: [],
			}),
		).toEqual([]);
	});

	it("finds the thread of a rollout whose session started in the smoke repository", () => {
		/** First rollout line of a session in `cwd`. */
		const meta = (cwd: string) =>
			JSON.stringify({ type: "session_meta", payload: { id: ours, cwd } });
		expect(
			sessionMetaThread(
				meta("/tmp/vw-measure-smoke-codex-x/repos/alpha"),
				"/tmp/vw-measure-smoke-codex-x/repos/alpha",
			),
		).toBe(ours);
		expect(
			sessionMetaThread(
				meta("/home/owner/work"),
				"/tmp/vw-measure-smoke-codex-x/repos/alpha",
			),
		).toBeNull();
		expect(sessionMetaThread("not json", "/tmp/x")).toBeNull();
	});

	it("reads the thread IDs from the JSON events of codex exec", () => {
		expect(
			codexThreadIds(
				[
					JSON.stringify({ type: "thread.started", thread_id: ours }),
					"not json",
					JSON.stringify({ type: "item.completed", item: { id: "x" } }),
					JSON.stringify({ type: "thread.started", thread_id: "../../etc" }),
				].join("\n"),
			),
		).toEqual([ours]);
	});
});

describe("verified removal", () => {
	it("removes a folder and confirms that it is gone", async () => {
		const root = await mkdtemp(join(tmpdir(), "vw-cleanup-test-"));
		const folder = join(root, "project");
		await mkdir(join(folder, "memory"), { recursive: true });
		await writeFile(join(folder, "memory", "t.jsonl"), "x");
		await expect(removeVerified(folder)).resolves.toBe(true);
		await expect(removeVerified(folder)).resolves.toBe(true);
	});

	it("reports false when the path is still there after the removal", async () => {
		const root = await mkdtemp(join(tmpdir(), "vw-cleanup-test-"));
		await expect(
			removeVerified(root, { remove: async () => {} }),
		).resolves.toBe(false);
	});
});

describe("cleanup stack", () => {
	it("runs every step in reverse order, also after a failed step, and counts leftovers", async () => {
		const order: string[] = [];
		const stack = new CleanupStack();
		stack.add("first", async () => {
			order.push("first");
			return true;
		});
		stack.add("broken", async () => {
			order.push("broken");
			throw new Error("rm failed");
		});
		stack.add("left", async () => {
			order.push("left");
			return false;
		});
		await expect(stack.run()).resolves.toEqual({
			removed: 1,
			leftovers: ["left", "broken"],
		});
		expect(order).toEqual(["left", "broken", "first"]);
		await expect(stack.run()).resolves.toEqual({ removed: 0, leftovers: [] });
	});

	it("runs the stack once on SIGTERM or SIGINT and exits with the signal code", async () => {
		const stack = new CleanupStack();
		let runs = 0;
		stack.add("rollout", async () => {
			runs += 1;
			return true;
		});
		const proc = new EventEmitter();
		const exits: number[] = [];
		/** Resolve when the fake process exits. */
		const exited = new Promise<void>((resolve) => {
			installSignalCleanup(stack, proc, (code) => {
				exits.push(code);
				resolve();
			});
		});
		proc.emit("SIGTERM");
		await exited;
		expect(runs).toBe(1);
		expect(exits).toEqual([143]);
	});

	it("exits with a failure code when a signal cleanup leaves something behind", async () => {
		const stack = new CleanupStack();
		stack.add("transcripts", async () => false);
		const proc = new EventEmitter();
		const code = await new Promise<number>((resolve) => {
			installSignalCleanup(stack, proc, resolve);
			proc.emit("SIGINT");
		});
		expect(code).toBe(1);
	});

	it("stops the running host programs before the cleanup steps on a signal", async () => {
		const stack = new CleanupStack();
		const order: string[] = [];
		stack.add("rollout", async () => {
			order.push("cleanup");
			return true;
		});
		const proc = new EventEmitter();
		await new Promise<number>((resolve) => {
			installSignalCleanup(stack, proc, resolve, async () => {
				order.push("stop");
			});
			proc.emit("SIGTERM");
		});
		expect(order).toEqual(["stop", "cleanup"]);
	});

	it("removes a foreign signal listener on claim, so only the cleanup decides the exit", async () => {
		const stack = new CleanupStack();
		stack.add("memory home", async () => true);
		const proc = new EventEmitter();
		const foreign: string[] = [];
		proc.on("SIGTERM", () => foreign.push("exit 143"));
		const code = await new Promise<number>((resolve) => {
			const claim = installSignalCleanup(stack, proc, resolve);
			claim();
			proc.emit("SIGTERM");
		});
		expect(code).toBe(143);
		expect(foreign).toEqual([]);
		expect(proc.listenerCount("SIGINT")).toBe(1);
	});

	it("lets a second run wait for the run in progress, so a signal never exits mid-step", async () => {
		const stack = new CleanupStack();
		let runs = 0;
		/** Let the slow step finish. */
		let finish: () => void = () => {};
		stack.add("codex rollout", async () => {
			runs += 1;
			await new Promise<void>((resolve) => {
				finish = resolve;
			});
			return true;
		});
		const first = stack.run();
		const second = stack.run();
		let secondDone = false;
		void second.then(() => {
			secondDone = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(secondDone).toBe(false);
		finish();
		await expect(first).resolves.toEqual({ removed: 1, leftovers: [] });
		await expect(second).resolves.toEqual({ removed: 1, leftovers: [] });
		expect(runs).toBe(1);
	});
});
