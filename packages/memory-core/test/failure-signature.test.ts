import {
	candidateTexts,
	type FailureTerm,
	failureCandidates,
	failureSignature,
	holdsTerm,
	matchesFailure,
} from "@memory-core/failure-signature";
import type { CommandRunner } from "@memory-core/secrets";
import { makeRepository, trackFiles } from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";
import { LEAKS } from "./fixtures/leaks";

/** Checkout of the fixture failures. */
const CWD = "/home/dev/alpha";

/** Candidates of `output` from a known test runner. */
function read(output: string, command = "bun test") {
	return failureCandidates(output, CWD, command);
}

/** Codes and classes of `output`, before the check of Git. */
function names(output: string): string[] {
	const { codes, classes } = read(output);
	return [...codes, ...classes];
}

/**
 * Fastest time of `whole` divided by the fastest time of `parts`, from eight rounds, the pattern
 * of `packages/protocol/test/memory-safety.test.ts`. One round runs both, so a load that comes or
 * goes in the middle does not hit only one of them.
 */
function fastestRatio(whole: () => unknown, parts: () => unknown): number {
	const rounds = Array.from({ length: 8 }, () => {
		const started = performance.now();
		whole();
		const between = performance.now();
		parts();
		return [between - started, performance.now() - between] as const;
	});
	return (
		Math.min(...rounds.map(([time]) => time)) /
		Math.min(...rounds.map(([, time]) => time))
	);
}

describe("failureCandidates", () => {
	it("takes codes, exception classes and paths without a line number", () => {
		expect(
			read(
				`PaymentDeclinedError: at src/valve/open.ts:12:5\n    code: 'ERR_VALVE_SHUT'\nat file://${CWD}/src/run.ts:3:1`,
			),
		).toEqual({
			codes: ["ERR_VALVE_SHUT"],
			tests: [],
			classes: ["PaymentDeclinedError"],
			paths: ["src/valve/open.ts", "src/run.ts"],
		});
	});

	it.each([
		"ENOENT",
		"EAI_AGAIN",
		"ERESOLVE",
		"ERR_HTTP2_STREAM_ERROR",
		"SQLITE_BUSY",
		"SQLITE_BUSY_SNAPSHOT",
		"TS2345",
		"CS0103",
		"E0382",
		"SC2086",
		"P2002",
		"PLR0913",
		"F401",
	])("takes the public code %s", (code) => {
		expect(names(`error ${code}: no reply`)).toEqual([code]);
	});

	it.each([
		"PAY_4417",
		"VALVE_SHUT",
		"PAY-1042",
		"VW4417",
		"EBSWYDPEHPKPXPAB",
		"EXPECTED",
		"ERR_",
		"ERR_1984",
		"ERR_CASE_19840312",
		"ERR_BORN19840312",
		"SQLITE_WINTER",
		"SQLITE_BUSY_WINTER",
		"ES2022",
		"UTF-8",
		"DATABASE_URL",
		"Error",
		"Exception",
		"JaneDoeFailure",
		"42P01",
		"B204",
		"S1234",
		"P1984",
		"X1234567",
		"/srv/clients/a.JaneDoeError",
		"jane@example.JaneDoeError",
		`${"Long".repeat(20)}Error`,
	])("takes no code from %s", (word) => {
		expect(names(`the word ${word} here`)).toEqual([]);
	});

	it.each(["(SQLSTATE 42P01)", "SQLSTATE: 42P01", "SQLSTATE[42P01]: x"])(
		"takes the code of %s",
		(text) => {
			expect(names(`relation "users" ${text}`)).toEqual(["42P01"]);
		},
	);

	it.each([
		["--- FAIL: TestParsesRemote (0.00s)", "TestParsesRemote"],
		["    --- FAIL: TestCart/keeps_the_discount (0.00s)", "keeps the discount"],
		["    --- FAIL: TestCart/keeps_the_discount (0.00s)", "TestCart"],
		["FAILED tests/t.py::test_parses_remote - x", "test_parses_remote"],
		["FAILED tests/t.py::test_parses[a[b]-c]", "test_parses"],
		["test remote::parses_remote ... FAILED", "parses_remote"],
		["(fail) remotes > parses a remote [0.12ms]", "parses a remote"],
		[" FAIL  test/a.ts > remotes > parses a remote", "parses a remote"],
		[" FAIL  |unit| test/a.ts > parses a remote", "parses a remote"],
		[" × parses a remote 12ms", "parses a remote"],
		["✖ parses a remote (1.2ms)", "parses a remote"],
		["  ● remotes › parses a remote\r", "parses a remote"],
		["not ok 3 - parses a remote # time=3ms", "parses a remote"],
		["  1) remotes\n       parses a remote:\n     Error: x", "parses a remote"],
		["--- FAIL: TestPasswordReset (0.0s)", "TestPasswordReset"],
	])("takes the failed test name of %j", (line, name) => {
		expect(read(line).tests).toContain(name);
		expect(read(line, "./deploy.sh").tests).toEqual([]);
	});

	it.each([
		["two words", "× two words"],
		["one normal word", "× word"],
		["an absolute path", "× reads /etc/hosts and gives a list"],
		["a home path", "× reads ~/notes.md and gives a list"],
		["an address", "× mails to jane@example.test each day"],
		["more than 100 characters", `× ${"a long name ".repeat(9)}`],
		["a cut phrase", "× the login uses a password hunter2 for admin"],
		["a text after a colon of no Mocha failure", "     parses a remote:"],
	])("takes no test name with %s", (_reason, line) => {
		expect(read(line).tests).toEqual([]);
	});

	it("takes only the test function of a Go subtest with a secret word", () => {
		const line = "--- FAIL: TestLogin/uses_password_hunter2_for_admin (0.0s)";
		expect(read(line).tests).toEqual(["TestLogin"]);
	});

	it("takes no path of more than 300 characters", () => {
		expect(read(`${"a".repeat(300)}.ts src/b.ts`).paths).toEqual(["src/b.ts"]);
	});

	it("reads a quoted path before the split on spaces", () => {
		expect(
			read(
				`open '${CWD}/docs/My Notes/plan.md'\nopen "/srv/My Files/a/b.txt"\nit doesn't read src/a.ts, isn't it`,
			).paths,
		).toEqual(["docs/My Notes/plan.md", "src/a.ts"]);
	});

	it("takes no path outside the checkout", () => {
		expect(
			read(
				`at load (/usr/lib/node/load.js:9)\nat x (node:internal/modules/run_main.js:1)\nat y (node_modules/zod/lib/types.js:4)\nat z (../other/secret.ts:1)\nsee https://example.com/docs/page.html\n~/clients/list.csv`,
			).paths.filter((path) => path.includes("/")),
		).toEqual([]);
	});

	it("takes root files after the paths with a folder", () => {
		expect(
			read("Makefile:12: missing separator\nbuild.zig:3\nsrc/a.ts:1").paths,
		).toEqual(["src/a.ts", "Makefile", "build.zig"]);
	});

	it.each([
		["an assignment", "API_TOKEN=ERR_ICE"],
		["a value below", "Contraseña:\nERR_ICE"],
		["a blank line before the value", "Contraseña:\n\nERR_ICE"],
		["continued lines", "db-secret: \\\n a \\\n ERR_ICE"],
		["a value that continues", "db-secret: a \\\nERR_ICE"],
		["a YAML block", "clave: |\n  ERR_ICE"],
		["a later word", "Invalid token supplied: the ERR_ICE"],
		["JSON", '{"authToken": "ERR_ICE"}'],
		["a camelCase name", "clientSecret ERR_ICE"],
		["a German label", "Das Passwort lautet ERR_ICE"],
		["a French label", "Mot de passe : ERR_ICE"],
		["a French name", "MOT_DE_PASSE=ERR_ICE"],
		["a name in a path", "//registry/:_authToken=ERR_ICE"],
		["an assignment to a path part", "config/clave=ERR_ICE"],
		["an assignment to a code", "ERR_TOKEN=ERR_ICE"],
	])("drops the text after a secret label: %s", (_name, text) => {
		const found = names(`${text}\nerror: ERR_VALVE_SHUT`);
		expect(found).toContain("ERR_VALVE_SHUT");
		expect(found).not.toContain("ERR_ICE");
	});

	it("keeps the text after a code, a class or a path with a secret word", () => {
		expect(
			candidateTexts(
				read(
					"ERR_TOKEN_STALE ERR_ONE\nTokenStaleError: ERR_TWO\nsrc/auth/token.ts:12:5 ERR_THREE\nkeyboard ERR_FOUR",
				),
			),
		).toEqual([
			"ERR_TOKEN_STALE",
			"ERR_ONE",
			"ERR_TWO",
			"ERR_THREE",
			"ERR_FOUR",
			"TokenStaleError",
			"src/auth/token.ts",
		]);
	});

	it("gives no texts that cannot name a failure together", () => {
		/** Texts of `output` that can start more work. */
		const texts = (output: string) => candidateTexts(read(output));
		expect(texts("a.txt\nsrc/b.ts")).toEqual([]);
		expect(texts("ENOENT TypeError")).toEqual([]);
		expect(texts("ENOENT src/b.ts")).toEqual(["ENOENT", "src/b.ts"]);
	});

	it("gives nothing for a text that holds a secret", () => {
		expect(
			candidateTexts(
				read("ERR_VALVE_SHUT\npassword=hunter2-hunter2\nsrc/valve/open.ts"),
			),
		).toEqual([]);
	});

	it("reads only the end of a long output, without its cut first line", () => {
		const line = "ERR_AT_START ERR_FILL ERR_LINE ERR_FAR ERR_OFF\n";
		const output = `${line}${"x".repeat(16 * 1024)} ERR_CUT\nERR_AT_END`;
		expect(names(output)).toEqual(["ERR_AT_END"]);
	});

	it.each([
		["one long word", "", "a"],
		["many colons", "", ":1"],
		["many dots", "", "a."],
		["a long test line", "× ", "a 1 "],
		["many quotes", "", "'/"],
		["many labels", "", "a_token/"],
		["many comment signs", "not ok 1 - ", " # "],
	])(
		"reads %s in linear time",
		(_name, start, unit) => {
			const parts = 16;
			/** Text of `length` characters: `start`, and then `unit` again and again. */
			const text = (length: number) =>
				(start + unit.repeat(length)).slice(0, length);
			const whole = text(16_000);
			const part = text(16_000 / parts);
			// Both sides read 16,000 characters, so a linear cost gives a ratio near 1 on any machine.
			// A quadratic cost gives a ratio near the number of parts.
			expect(
				fastestRatio(
					() => {
						read(whole);
						read(`${whole}\nx`);
					},
					() => {
						for (let index = 0; index < parts; index += 1) {
							read(part);
							read(`${part}\nx`);
						}
					},
				),
			).toBeLessThan(5);
		},
		60_000,
	);

	it("reads a name with color codes inside", () => {
		expect(names("\u001b[31mERR_\u001b[1mVALVE_SHUT\u001b[0m: x")).toEqual([
			"ERR_VALVE_SHUT",
		]);
	});
});

describe("failureSignature", () => {
	it.each(Object.entries(LEAKS))(
		"keeps the value local: %s",
		async (_name, leak) => {
			const text = (await signature(`${leak.output}\nERR_VALVE_SHUT`))
				.map((term) => term.text)
				.join(" ");
			expect(text).toBe("ERR_VALVE_SHUT");
		},
	);

	it("keeps a class or an ERR code only when it is public or in tracked source", async () => {
		const found = await signature(
			"ERR_VALVE_SHUT ERR_VALVE_LATE ERR_INVALID_ARG_TYPE ERR_INVALID_LOPEZ\nValveError: x\nLopezError: x\nDataFileError: x\nTypeError: x",
		);
		expect(found.map((term) => term.text)).toEqual([
			"ERR_VALVE_SHUT",
			"ERR_INVALID_ARG_TYPE",
			"ValveError",
			"TypeError",
		]);
	});

	it("keeps system, compiler and SQLSTATE codes without a check", async () => {
		const found = await signature(
			"TS2345 ENOENT SQLSTATE 42P01 SQLITE_BUSY_SNAPSHOT",
		);
		expect(found.map((term) => term.text)).toEqual([
			"TS2345",
			"ENOENT",
			"42P01",
			"SQLITE_BUSY_SNAPSHOT",
		]);
	});

	it("counts SQLITE_BUSY as a common name", async () => {
		expect(await signature("SQLITE_BUSY: the database is locked")).toEqual([]);
	});

	/** Signature of `output` in a checkout with three tracked files. */
	async function signature(output: string, run?: CommandRunner) {
		const { path } = await makeRepository();
		await trackFiles(path, {
			"src/valve.ts": "class ValveError {}\nfail('ERR_VALVE_SHUT');\n",
			"src/cases.ts": [..."ABCDEFGHIJKL"].map((x) => `ERR_CASE_${x}`).join(" "),
			"test/data.json": '"DataFileError"',
			"src/index.ts": "",
			"test/a.test.ts": 'it("parses a remote", () => {});',
		});
		const candidates = failureCandidates(output, path, "bun test");
		return failureSignature(candidates, path, 10_000, run);
	}

	it("keeps tracked paths and tests, and marks common terms", async () => {
		expect(
			await signature(
				"× parses a remote\n× greets Maria Lopez today\nTypeError: ERR_VALVE_SHUT\nsrc/valve.ts:1 src/index.ts:2 src/lopez.ts:3",
			),
		).toEqual([
			{ text: "ERR_VALVE_SHUT", path: false, common: false },
			{ text: "parses a remote", path: false, common: false },
			{ text: "TypeError", path: false, common: true },
			{ text: "src/valve.ts", path: true, common: false },
			{ text: "src/index.ts", path: true, common: true },
		]);
	});

	it("gives no term at all when Git fails or is late", async () => {
		for (const code of [124, 127, 128])
			expect(
				await signature("ERR_VALVE_SHUT in src/valve.ts", async () => ({
					code,
					stdout: "src/valve.ts\0",
					stderr: "",
				})),
			).toEqual([]);
	});

	it("gives no term when no memory could belong to the failure", async () => {
		expect(await signature("TypeError: ENOENT")).toEqual([]);
		expect(await signature("src/valve.ts:1 no table")).toEqual([]);
		expect(await signature("TypeError in src/index.ts")).toEqual([]);
	});

	it("keeps at most eight terms", async () => {
		const many = [..."ABCDEFGHIJKL"].map((letter) => `ERR_CASE_${letter}`);
		expect(await signature(many.join("\n"))).toHaveLength(8);
	});
});

describe("holdsTerm", () => {
	it("finds whole terms only", () => {
		expect(holdsTerm("When ERR_VALVE fails.", "ERR_VALVE")).toBe(true);
		expect(holdsTerm("When ERR_VALVE_SHUT fails", "ERR_VALVE")).toBe(false);
		expect(holdsTerm("See src/a.ts.", "src/a.ts")).toBe(true);
		expect(holdsTerm("See apps/src/a.ts", "src/a.ts")).toBe(false);
		expect(holdsTerm("See src/a.tsx", "src/a.ts")).toBe(false);
		expect(holdsTerm("errors.PaymentError", "PaymentError")).toBe(true);
	});
});

describe("matchesFailure", () => {
	/** Term `text` of a signature. */
	const term = (text: string, common: boolean, path = false): FailureTerm => ({
		text,
		common,
		path,
	});
	const signature = [
		term("ERR_VALVE", false),
		term("ENOENT", true),
		term("TypeError", true),
		term("src/open.ts", false, true),
		term("src/shut.ts", false, true),
		term("src/index.ts", true, true),
	];
	/** Whether a snippet with `text` enters, with each term in `fresh` new. */
	const enters = (text: string, fresh = signature.map((item) => item.text)) =>
		matchesFailure(text, signature, new Set(fresh));

	it("needs one specific name, or a path with a name", () => {
		expect(enters("On ERR_VALVE, run the setup")).toBe(true);
		expect(enters("On ENOENT in src/open.ts, run the setup")).toBe(true);
		expect(enters("On ENOENT, run the setup")).toBe(false);
		expect(enters("On ENOENT or TypeError, run the setup")).toBe(false);
		expect(enters("src/open.ts needs the flag")).toBe(false);
		expect(enters("src/open.ts and src/shut.ts need the flag")).toBe(false);
		expect(enters("On ENOENT in src/index.ts, run the setup")).toBe(false);
		expect(enters("The valve needs the flag")).toBe(false);
	});

	it("needs a new term", () => {
		expect(enters("On ERR_VALVE, run the setup", ["ENOENT"])).toBe(false);
		expect(enters("On ENOENT in src/open.ts", ["ENOENT"])).toBe(true);
	});
});
