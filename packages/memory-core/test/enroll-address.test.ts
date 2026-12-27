import { PassThrough } from "node:stream";
import { runCli } from "@memory-core/cli";
import { main, terminalQuestion } from "@memory-core/main";
import {
	enrollCommand,
	flushCommand,
	packageVersion,
} from "@memory-core/program";
import type { MemoryRuntime } from "@memory-core/runtime";
import { ensureConfig } from "@memory-core/store";
import {
	enrolledService,
	makeRepository,
	tempDir,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
});

/** A fake service, and the runtime of a computer that has no stored address yet. */
async function newComputer() {
	const fixture = await enrolledService({});
	const { openBrowser } = fixture.runtime;
	fixture.service.seen.length = 0;
	return { ...fixture, runtime: await testRuntime({ openBrowser }) };
}

/** Run `enroll` in `cwd`. Returns the code, the printed lines and the service address questions. */
async function runEnroll(
	runtime: MemoryRuntime,
	cwd: string,
	options: { answer?: string; args?: string[]; program?: string } = {},
) {
	const lines: string[] = [];
	const questions: string[] = [];
	const code = await runCli(["enroll", ...(options.args ?? [])], runtime, {
		cwd,
		output: { print: (line) => lines.push(line) },
		program: options.program,
		...("answer" in options
			? {
					ask: async (question: string, signal?: AbortSignal) => {
						if (signal) return undefined;
						questions.push(question);
						return options.answer;
					},
				}
			: {}),
	});
	return { code, lines, questions };
}

describe("service address of an enrollment", () => {
	it("asks one time, stores the address, and does not ask for the next repository", async () => {
		const { runtime, repository, service } = await newComputer();
		const first = await runEnroll(runtime, repository.path, {
			answer: ` ${service.origin}/ `,
		});
		expect(first.code).toBe(0);
		expect(first.questions).toHaveLength(1);
		expect(first.questions[0]).toContain("Address");
		const next = await makeRepository("git@github.com:example/next.git");
		const second = await runEnroll(runtime, next.path, { answer: "unused" });
		expect(second).toMatchObject({ code: 0, questions: [] });
	});

	it("does not ask when the command names the address", async () => {
		const { runtime, repository, service } = await newComputer();
		const result = await runEnroll(runtime, repository.path, {
			answer: "unused",
			args: ["--origin", service.origin],
		});
		expect(result).toMatchObject({ code: 0, questions: [] });
	});

	it("reads a host name without a scheme as HTTPS", async () => {
		const { runtime, repository } = await newComputer();
		const asked: string[] = [];
		runtime.fetch = (async (input: string | URL | Request) => {
			asked.push(String(input));
			return new Response(null, { status: 500 });
		}) as typeof fetch;
		await runEnroll(runtime, repository.path, { answer: "vault.example.test" });
		expect(asked[0]).toBe("https://vault.example.test/oauth/register");
	});

	it.each([
		"http://vault.example.test",
		"https://vault.example.test/mcp",
		"not an address",
	])("refuses the address %s and stores nothing", async (answer) => {
		const { runtime, repository, service } = await newComputer();
		const result = await runEnroll(runtime, repository.path, { answer });
		expect(result.code).toBe(1);
		expect(result.questions).toHaveLength(1);
		expect(result.lines.join("\n")).toContain("https://");
		expect(service.seen).toEqual([]);
		expect((await ensureConfig(runtime)).origin).toBeUndefined();
	});

	it.each([
		["without a terminal", {}],
		["without an answer", { answer: undefined }],
		["with an empty answer", { answer: " " }],
	])("prints the complete command %s", async (_name, options) => {
		const { runtime, repository } = await newComputer();
		const { code, lines } = await runEnroll(runtime, repository.path, {
			...options,
			program: "/opt/plugin/dist/cli.js",
		});
		expect(code).toBe(1);
		expect(lines.join("\n")).toContain(
			'node "/opt/plugin/dist/cli.js" enroll --origin https://YOUR-VAULTWIRE-ADDRESS',
		);
	});

	it("checks the repository before it asks", async () => {
		const { runtime } = await newComputer();
		const result = await runEnroll(runtime, await tempDir(), { answer: "x" });
		expect(result).toEqual({
			code: 1,
			lines: ["Enrollment refused: not_a_repository."],
			questions: [],
		});
	});

	it("gives the question of main to the program", async () => {
		const { runtime, repository, service } = await newComputer();
		const lines: string[] = [];
		const code = await main(["enroll"], {
			cwd: repository.path,
			runtime: async () => runtime,
			output: { print: (line) => lines.push(line) },
			ask: async (_, signal) => (signal ? undefined : service.origin),
		});
		expect(code).toBe(0);
	});
});

describe("terminalQuestion", () => {
	it("releases stdin on cancellation without echoing a partial paste", async () => {
		const input = new PassThrough();
		const output = Object.assign(new PassThrough(), { isTTY: true });
		const controller = new AbortController();
		const answer = terminalQuestion(input, output)("", controller.signal);
		input.write("private-code");
		controller.abort();
		expect(input.isPaused()).toBe(true);
		expect(await answer).toBeUndefined();
		expect(String(output.read())).not.toContain("private-code");
	});

	it("returns the typed line", async () => {
		const [input, output] = [new PassThrough(), new PassThrough()];
		const answer = terminalQuestion(input, output)("Address: ");
		input.write("https://vault.example.test\n");
		expect(await answer).toBe("https://vault.example.test");
		expect(String(output.read())).toContain("Address: ");
	});

	it("returns undefined when the input ends", async () => {
		const input = new PassThrough();
		const answer = terminalQuestion(input, new PassThrough())("Address: ");
		input.end();
		expect(await answer).toBeUndefined();
	});
});

describe("program command of a published package", () => {
	it("names the exact version and not the plugin folder", () => {
		vi.stubGlobal("VAULTWIRE_MEMORY_PACKAGE", "example-memory@1.2.3");
		const path = "/opt/plugin/dist/cli.js";
		expect(enrollCommand(path)).toBe("npx -y example-memory@1.2.3 enroll");
		expect(flushCommand(path)).toBe("npx -y example-memory@1.2.3 flush");
		expect(enrollCommand()).toBe("npx -y example-memory@1.2.3 enroll");
		expect(packageVersion()).toBe("1.2.3");
	});

	it("keeps the path in a checkout", () => {
		expect(enrollCommand("/opt/plugin/dist/cli.js")).toBe(
			'node "/opt/plugin/dist/cli.js" enroll',
		);
		expect(packageVersion()).toBe("0.0.0");
	});
});
