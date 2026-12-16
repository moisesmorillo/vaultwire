import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHostEvents } from "@memory-codex/host-events";
import { threadSessionKey } from "@memory-codex/host-process";
import type { MemoryRuntime, TokenKeeper } from "@vaultwire/memory-core";
import { enrolledService, recallReply } from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Codex session ID of the fixture thread. */
const SESSION = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** PID of the fixture Codex process. */
const CODEX_PID = 4242;

/** Stored core state of the session key `key`, or `undefined`. */
async function storedState(runtime: MemoryRuntime, key: string) {
	const path = join(runtime.directories.state, "sessions", `${key}.json`);
	return readFile(path, "utf8").then(
		(text) =>
			JSON.parse(text) as {
				turn: { index: number } | null;
				recalled: unknown[];
			},
		() => undefined,
	);
}

describe("createHostEvents", () => {
	it("counts each event as use, and gives the thread of the call to the hook", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const touched: string[] = [];
		let checks = 0;
		const keeper: TokenKeeper = {
			touch: (cwd) => touched.push(cwd),
			check: async () => {
				checks += 1;
			},
			start: () => {},
			stop: () => {},
		};
		const handle = createHostEvents({
			runtime,
			keeper,
			resolveCodex: async () => ({ pid: CODEX_PID }),
			enrollCommand: "enroll",
			startRetry: () => {},
		});
		/** Prompt input of turn `turnId`. */
		const prompt = (turnId: string) => ({
			hook_event_name: "UserPromptSubmit",
			session_id: SESSION,
			turn_id: turnId,
			transcript_path: null,
			cwd: repository.path,
			prompt: "fix parseRemote",
		});
		/** Number of the open turn. */
		const turn = async () =>
			(await storedState(runtime, threadSessionKey(CODEX_PID, SESSION)))?.turn
				?.index;
		await handle(prompt("turn-1"), SESSION);
		expect(await turn()).toBe(1);
		await handle(prompt("turn-a"), "01a27c73-12b9-7980-b178-97d0c92945bb");
		expect(await turn()).toBe(1);
		await handle(prompt("turn-2"), undefined);
		expect(await turn()).toBe(2);
		expect(touched).toEqual(Array(3).fill(repository.path));
		expect(checks).toBe(3);
	});
});
