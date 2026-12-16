import { readdir, readFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { MemoryRuntime } from "@memory-core/runtime";
import { testRuntime } from "@memory-core/test-fixtures/service";
import {
	claimTerms,
	newTerms,
	releaseTerms,
	reserveSnippets,
} from "@memory-core/work-state";
import { describe, expect, it } from "vitest";

/** Session of the tests under the host key `sessionKey`. */
function session(hostSessionId = "session-0001", sessionKey = "claude-1") {
	return { sessionKey, hostSessionId, cwd: "/" };
}

/** Folder of the records of `runtime`. */
function records(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "work");
}

describe("covered terms", () => {
	it("gives each term one time, and again after a release", async () => {
		const runtime = await testRuntime();
		expect(await claimTerms(runtime, session(), ["A", "B"])).toEqual([
			"A",
			"B",
		]);
		expect(await claimTerms(runtime, session(), ["b", "C"])).toEqual(["C"]);
		await releaseTerms(runtime, session(), ["A"]);
		expect(await newTerms(runtime, session(), ["A", "B", "C"])).toEqual(["A"]);
	});

	it("starts empty for another host session under the same key", async () => {
		const runtime = await testRuntime();
		await claimTerms(runtime, session(), ["A"]);
		expect(await newTerms(runtime, session("session-0002"), ["A"])).toEqual([
			"A",
		]);
	});

	it("keeps the newest 256 terms, and no text of them", async () => {
		const runtime = await testRuntime();
		const terms = Array.from({ length: 257 }, (_, index) => `TERM_${index}`);
		for (const part of [terms.slice(0, 200), terms.slice(200)])
			await claimTerms(runtime, session(), part);
		expect(await newTerms(runtime, session(), terms)).toEqual(["TERM_0"]);
		const path = join(records(runtime), "claude-1.json");
		expect(await readFile(path, "utf8")).not.toContain("TERM");
	});

	it("removes the records that did not change for 30 days when a session starts", async () => {
		const runtime = await testRuntime();
		const day = 24 * 60 * 60;
		const now = runtime.now() / 1_000;
		for (const [key, days] of [
			["claude-2", 31],
			["claude-3", 29],
		] as const) {
			await claimTerms(runtime, session("session-0001", key), ["A"]);
			const changed = now - days * day;
			await utimes(join(records(runtime), `${key}.json`), changed, changed);
		}
		await claimTerms(runtime, session(), ["A"]);
		const names = await readdir(records(runtime));
		expect(names.filter((name) => name.endsWith(".json")).sort()).toEqual([
			"claude-1.json",
			"claude-3.json",
		]);
	});
});

describe("reserveSnippets", () => {
	it("gives the limit in each turn, also to calls at the same time", async () => {
		const runtime = await testRuntime();
		/** Reserve two snippets of turn `turn`, three at most. */
		const reserve = (turn: number) =>
			reserveSnippets(runtime, session(), turn, 2, 3);
		const first = await Promise.all([reserve(1), reserve(1), reserve(1)]);
		expect(first.sort()).toEqual([0, 1, 2]);
		expect(await reserve(2)).toBe(2);
		expect(await reserve(2)).toBe(1);
	});
});
