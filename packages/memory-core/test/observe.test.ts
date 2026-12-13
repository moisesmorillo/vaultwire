import {
	classifyTestRun,
	DEFAULT_ENROLL_COMMAND,
	enrollCommand,
	flushCommand,
	observeTest,
} from "@memory-core/index";
import { currentSession } from "@memory-core/session";
import {
	enrolledService,
	recallReply,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

describe("classifyTestRun", () => {
	it.each([
		[{ command: "bun run test", outcome: "pass" }, null],
		[{ command: "bun run test", outcome: "fail" }, null],
		[{ command: "", outcome: "pass" }, "empty"],
		[{ command: "x".repeat(257), outcome: "pass" }, "too_long"],
		[
			{ command: "bun run test", outcome: "pass", background: true },
			"background",
		],
		[
			{ command: "bun run test", outcome: "fail", interrupted: true },
			"interrupted",
		],
		[
			{ command: "bun run test | tee x", outcome: "pass" },
			"masked_exit_status",
		],
		[
			{ command: "bun run test || true", outcome: "pass" },
			"masked_exit_status",
		],
		[{ command: "bun run test; true", outcome: "pass" }, "masked_exit_status"],
		[{ command: "bun run test &", outcome: "pass" }, "masked_exit_status"],
	] as const)("classifies %j as %s", (run, reason) => {
		expect(classifyTestRun(run)).toBe(reason);
	});
});

describe("observeTest", () => {
	it("records an attested run and skips a refused one with its reason", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const context = {
			sessionKey: "claude-1",
			hostSessionId: "session-0001",
			cwd: repository.path,
		};
		expect(
			await observeTest(runtime, context, {
				command: "bun run test",
				outcome: "pass",
			}),
		).toEqual({ status: "observed" });
		expect(
			await observeTest(runtime, context, {
				command: "bun run lint | tee x",
				outcome: "pass",
			}),
		).toEqual({ status: "skipped", reason: "masked_exit_status" });
		expect(
			await observeTest(runtime, context, {
				command: "bun run e2e",
				outcome: "pass",
				background: true,
			}),
		).toEqual({ status: "skipped", reason: "background" });
		const state = await currentSession(runtime, context);
		expect(state?.tests.map((row) => row.command)).toEqual(["bun run test"]);
	});
});

describe("program commands", () => {
	it("names the program on PATH by default", () => {
		expect(enrollCommand()).toBe("vaultwire-memory enroll");
		expect(enrollCommand()).toBe(DEFAULT_ENROLL_COMMAND);
		expect(flushCommand()).toBe("vaultwire-memory flush");
	});

	it("runs a host program bundle with node, with the path quoted", () => {
		expect(enrollCommand("/opt/my plugin/dist/cli.js")).toBe(
			'node "/opt/my plugin/dist/cli.js" enroll',
		);
		expect(flushCommand("/opt/plugin/dist/cli.js")).toBe(
			'node "/opt/plugin/dist/cli.js" flush',
		);
	});

	it("refuses a program path that the quotes cannot hold", () => {
		expect(() => enrollCommand('/opt/a"b/cli.js')).toThrow();
		expect(() => enrollCommand("/opt/a$b/cli.js")).toThrow();
		expect(() => flushCommand("relative/cli.js")).toThrow();
	});
});
