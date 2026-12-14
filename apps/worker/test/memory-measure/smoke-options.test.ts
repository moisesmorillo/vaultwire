import {
	debugLine,
	hostExit,
	parseSmokeArgs,
	runHostProgram,
} from "@worker-tooling/memory-measure/smoke-options";
import { describe, expect, it } from "vitest";

describe("cross-host smoke options", () => {
	it("runs every pair without debug output by default", () => {
		expect(parseSmokeArgs([])).toEqual({ debug: false, pairs: null });
	});

	it("reads --debug and repeated --pair options", () => {
		expect(
			parseSmokeArgs(["--debug", "--pair", "claude:pi", "--pair", "pi:claude"]),
		).toEqual({
			debug: true,
			pairs: [
				{ writer: "claude", reader: "pi" },
				{ writer: "pi", reader: "claude" },
			],
		});
	});

	it("refuses an unknown option, an unknown host and a pair of one host", () => {
		expect(() => parseSmokeArgs(["--verbose"])).toThrow(/Unknown option/);
		expect(() => parseSmokeArgs(["--pair", "claude:gemini"])).toThrow(/--pair/);
		expect(() => parseSmokeArgs(["--pair", "pi:pi"])).toThrow(/--pair/);
		expect(() => parseSmokeArgs(["--pair"])).toThrow(/--pair/);
	});
});

describe("host exit of the cross-host smoke", () => {
	it("keeps only the exit code, the signal and the timeout flag of a failure", () => {
		const error = Object.assign(new Error("Command failed: claude -p secret"), {
			code: 1,
			signal: null,
			killed: false,
			stdout: "model answer",
			stderr: "token abc",
		});
		expect(hostExit(error)).toEqual({ code: 1, signal: null, timedOut: false });
	});

	it("marks a killed run as timed out, and a spawn error code as no exit code", () => {
		expect(
			hostExit(
				Object.assign(new Error("x"), { killed: true, signal: "SIGTERM" }),
			),
		).toEqual({ code: null, signal: "SIGTERM", timedOut: true });
		expect(hostExit(Object.assign(new Error("x"), { code: "ENOENT" }))).toEqual(
			{ code: null, signal: null, timedOut: false },
		);
	});

	it("reports a success as exit code 0", () => {
		expect(hostExit(undefined)).toEqual({
			code: 0,
			signal: null,
			timedOut: false,
		});
	});
});

describe("debug lines of the cross-host smoke", () => {
	it("prints the stage and the named fields only", () => {
		expect(
			debugLine("writer", {
				pair: "claude->pi",
				code: 1,
				signal: null,
				timedOut: false,
			}),
		).toBe("[smoke] writer pair=claude->pi code=1 signal=null timedOut=false");
	});
});

describe("host program run of the cross-host smoke", () => {
	it("closes standard input, so a program that reads it to the end does not wait", async () => {
		const result = await runHostProgram(
			process.execPath,
			[
				"-e",
				"let n=0;process.stdin.on('data',(d)=>{n+=d.length});process.stdin.on('end',()=>process.stdout.write('eof '+n))",
			],
			{
				cwd: process.cwd(),
				env: { PATH: process.env.PATH ?? "" },
				timeoutMs: 5_000,
			},
		);
		expect(result).toEqual({
			answer: "eof 0",
			exit: { code: 0, signal: null, timedOut: false },
		});
	});

	it("gives the exit code of a failed program and no output", async () => {
		const result = await runHostProgram(
			process.execPath,
			["-e", "process.stdout.write('secret answer');process.exit(3)"],
			{
				cwd: process.cwd(),
				env: { PATH: process.env.PATH ?? "" },
				timeoutMs: 5_000,
			},
		);
		expect(result).toEqual({
			answer: "",
			exit: { code: 3, signal: null, timedOut: false },
		});
	});
});
