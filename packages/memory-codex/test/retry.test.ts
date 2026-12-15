import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { threadSessionKey } from "@memory-codex/host-process";
import {
	automaticRecall,
	proposeCandidate,
	stagedSessionKeys,
	takeRetryReport,
} from "@vaultwire/memory-core";
import {
	enrolledService,
	freezeMonotonic,
	processEnvironment,
	recallReply,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Retry bundle that the hook starts. */
const RETRY = fileURLToPath(new URL("../dist/retry.js", import.meta.url));

/** Codex session ID of the fixture thread. */
const SESSION_ID = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

describe("retry bundle", { timeout: 60_000 }, () => {
	it("sends the staged entry of its key and leaves a report for the next hook", async () => {
		const { runtime, repository, service } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": () => ({
				status: 422,
				body: { error: "invalid_candidate", message: "x" },
			}),
		});
		// A Codex process that ended.
		const pid = spawnSync(process.execPath, ["-e", ""]).pid;
		const key = threadSessionKey(pid, SESSION_ID);
		const context = {
			sessionKey: key,
			hostSessionId: SESSION_ID,
			cwd: repository.path,
		};
		await automaticRecall(runtime, {
			...context,
			turnId: "turn-1",
			prompt: "check parseRemote",
			startedAt: freezeMonotonic(runtime),
		});
		const staged = await proposeCandidate(runtime, context, {
			schema_version: 1,
			kind: "procedure",
			condition: "When a Stop hook leaves an entry",
			learning: "The retry process sends it.",
			evidence: [{ type: "user_statement", observation: "The owner said so." }],
			source: join("packages", "memory-codex", "src", "retry-main.ts"),
			recalled_ids: [],
		});
		expect(staged.status).toBe("staged");
		const env = {
			PATH: process.env.PATH,
			...(await processEnvironment(runtime)),
		};
		const status = await new Promise<number | null>((resolve, reject) => {
			const child = spawn("node", [RETRY, "session", key], {
				cwd: repository.path,
				env,
				stdio: "ignore",
			});
			child.on("error", reject);
			child.on("close", resolve);
		});
		expect(status).toBe(0);
		expect(
			service.seen.filter((request) => request.path === "/memory/v1/capture"),
		).toHaveLength(1);
		expect(await stagedSessionKeys(runtime)).toEqual([]);
		expect(await takeRetryReport(runtime, key)).toBe(
			"Vaultwire memory, background retry: 1 failed.",
		);
	});
});
