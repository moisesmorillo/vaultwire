import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	automaticRecall,
	hostSessionOf,
	isSessionKey,
	SessionNotFoundError,
	sessionWrittenAt,
} from "@memory-core/index";
import { readSession, updateSession } from "@memory-core/session";
import {
	freezeMonotonic,
	makeRepository,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

describe("sessionWrittenAt", () => {
	it("gives the last write time of a session state, or undefined", async () => {
		const runtime = await testRuntime();
		expect(await sessionWrittenAt(runtime, "claude-1")).toBeUndefined();
		const before = Date.now();
		await automaticRecall(runtime, {
			sessionKey: "claude-1",
			hostSessionId: "session-0001",
			cwd: (await makeRepository()).path,
			turnId: "turn-1",
			prompt: "fix parseRemote",
			startedAt: freezeMonotonic(runtime),
		});
		const written = await sessionWrittenAt(runtime, "claude-1");
		expect(written).toBeGreaterThanOrEqual(before - 1_000);
		await expect(sessionWrittenAt(runtime, "../x")).rejects.toThrow();
	});
});

describe("hostSessionOf", () => {
	it("returns undefined for a session key without state", async () => {
		const runtime = await testRuntime();
		expect(await hostSessionOf(runtime, "claude-1")).toBeUndefined();
	});

	it("returns the host session ID that the last hook stored", async () => {
		const runtime = await testRuntime();
		const base = { sessionKey: "claude-1", cwd: "/" };
		await updateSession(
			runtime,
			{ ...base, hostSessionId: "session-aaaa" },
			(state) => state,
		);
		expect(await hostSessionOf(runtime, "claude-1")).toBe("session-aaaa");
		await updateSession(
			runtime,
			{ ...base, hostSessionId: "session-bbbb" },
			(state) => state,
		);
		expect(await hostSessionOf(runtime, "claude-1")).toBe("session-bbbb");
	});

	it("refuses a session key that could leave the sessions directory", async () => {
		const runtime = await testRuntime();
		await expect(hostSessionOf(runtime, "../x")).rejects.toThrow();
	});
});

describe("attached session context", () => {
	it("never creates a state, and never resets the state of a newer host session", async () => {
		const runtime = await testRuntime();
		const base = { sessionKey: "claude-1", cwd: "/", attach: true as const };
		await expect(
			updateSession(
				runtime,
				{ ...base, hostSessionId: "session-aaaa" },
				(state) => state,
			),
		).rejects.toBeInstanceOf(SessionNotFoundError);
		expect(await readSession(runtime, "claude-1")).toBeUndefined();
		await updateSession(
			runtime,
			{ sessionKey: "claude-1", cwd: "/", hostSessionId: "session-bbbb" },
			(state) => ({ ...state, notice_shown: true }),
		);
		await expect(
			updateSession(
				runtime,
				{ ...base, hostSessionId: "session-aaaa" },
				(state) => state,
			),
		).rejects.toBeInstanceOf(SessionNotFoundError);
		const stored = await readSession(runtime, "claude-1");
		expect(stored?.host_session_id).toBe("session-bbbb");
		expect(stored?.notice_shown).toBe(true);
		const attached = await updateSession(
			runtime,
			{ ...base, hostSessionId: "session-bbbb" },
			(state) => ({ ...state, deliberate: 1 }),
		);
		expect(attached.deliberate).toBe(1);
	});
});

describe("enroll notice", () => {
	it("names the enroll command that the host passes", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const outcome = await automaticRecall(runtime, {
			sessionKey: "claude-1",
			hostSessionId: "session-aaaa",
			cwd: path,
			turnId: "turn-1",
			prompt: "fix parseRemote",
			startedAt: freezeMonotonic(runtime),
			enrollCommand: 'node "/opt/plugin/dist/cli.js" enroll',
		});
		expect(outcome.notice).toContain('`node "/opt/plugin/dist/cli.js" enroll`');
	});
});

describe("testing export", () => {
	it("points the test-only export at the fixture module itself", async () => {
		const manifest = JSON.parse(
			readFileSync(
				fileURLToPath(new URL("../package.json", import.meta.url)),
				"utf8",
			),
		) as { exports: Record<string, string> };
		expect(manifest.exports["./testing"]).toBe("./test/fixtures/service.ts");
	});
});

describe("isSessionKey", () => {
	it("accepts 1 to 128 characters of the key alphabet and refuses the rest", () => {
		expect(isSessionKey("codex-4242-0123456789abcdef")).toBe(true);
		expect(isSessionKey("a".repeat(128))).toBe(true);
		for (const key of ["", "a".repeat(129), "../x", "a/b", "a.b", "a b"])
			expect(isSessionKey(key)).toBe(false);
	});
});
