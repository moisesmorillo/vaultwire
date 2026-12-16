import { HOSTS } from "@worker-tooling/memory-measure/fixtures";
import {
	debugLine,
	hostExit,
	pairFact,
	parseSmokeArgs,
	runHostProgram,
	stopHostPrograms,
} from "@worker-tooling/memory-measure/smoke-options";
import { describe, expect, it } from "vitest";

describe("cross-host smoke options", () => {
	it("runs every pair without debug output by default", () => {
		expect(parseSmokeArgs([])).toEqual({
			debug: false,
			pairs: null,
			natural: false,
			hosts: null,
			sessions: null,
			skill: true,
			repeat: 1,
			eventsFolder: null,
		});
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
			natural: false,
			hosts: null,
			sessions: null,
			skill: true,
			repeat: 1,
			eventsFolder: null,
		});
	});

	it("reads --natural and its hosts", () => {
		expect(
			parseSmokeArgs(["--natural", "--host", "pi", "--host", "codex"]),
		).toMatchObject({ natural: true, hosts: ["pi", "codex"] });
		expect(() => parseSmokeArgs(["--natural", "--host", "x"])).toThrow(
			/--host/,
		);
		expect(() => parseSmokeArgs(["--host", "pi"])).toThrow(/--natural/);
		expect(() => parseSmokeArgs(["--natural", "--pair", "pi:codex"])).toThrow(
			/--pair/,
		);
	});

	it("reads the sessions, the repeats and the events folder of --natural", () => {
		expect(
			parseSmokeArgs([
				"--natural",
				"--no-skill",
				"--repeat",
				"5",
				"--session",
				"known",
				"--session",
				"fix",
				"--events",
				"/tmp/events",
			]),
		).toMatchObject({
			repeat: 5,
			skill: false,
			sessions: ["known", "fix"],
			eventsFolder: "/tmp/events",
		});
		for (const value of ["0", "1.5", "21", "x", undefined])
			expect(() =>
				parseSmokeArgs(["--natural", "--repeat", ...(value ? [value] : [])]),
			).toThrow(/--repeat/);
		expect(() => parseSmokeArgs(["--natural", "--session", "x"])).toThrow(
			/--session/,
		);
		expect(() => parseSmokeArgs(["--natural", "--events", "x"])).toThrow(
			/--events/,
		);
		for (const option of [
			["--no-skill"],
			["--repeat", "2"],
			["--session", "fix"],
			["--events", "/tmp/events"],
		])
			expect(() => parseSmokeArgs(option)).toThrow(/needs --natural/);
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
			output: "eof 0",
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
			output: "secret answer",
			exit: { code: 3, signal: null, timedOut: false },
		});
	});

	it("stops a running host program on request and reports it as signalled", async () => {
		const running = runHostProgram(
			process.execPath,
			["-e", "setTimeout(() => {}, 60_000)"],
			{
				cwd: process.cwd(),
				env: { PATH: process.env.PATH ?? "" },
				timeoutMs: 30_000,
			},
		);
		await new Promise((resolve) => setTimeout(resolve, 200));
		await stopHostPrograms();
		const result = await running;
		expect(result.exit.signal).toBe("SIGTERM");
		expect(result.answer).toBe("");
	});

	it("starts no host program after a stop", async () => {
		await stopHostPrograms();
		const result = await runHostProgram(
			process.execPath,
			["-e", "process.stdout.write('ran')"],
			{
				cwd: process.cwd(),
				env: { PATH: process.env.PATH ?? "" },
				timeoutMs: 30_000,
			},
		);
		expect(result).toEqual({
			answer: "",
			output: "",
			exit: { code: null, signal: "SIGTERM", timedOut: false },
		});
	});

	it("gives each of the six pairs its own fact identifier, so two pairs with one reader never share a fact", () => {
		const facts = HOSTS.flatMap((writer) =>
			HOSTS.filter((reader) => reader !== writer).map((reader) =>
				pairFact(writer, reader, 0.5),
			),
		);
		expect(new Set(facts.map((fact) => fact.identifier)).size).toBe(6);
		expect(new Set(facts.map((fact) => fact.marker)).size).toBe(6);
		expect(pairFact("codex", "pi", 0.123456789)).toEqual({
			identifier: "smokeMarkerCodexPi",
			marker: "smkcodexpi123456",
		});
	});
});
