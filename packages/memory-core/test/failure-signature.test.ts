import {
	failureSignature,
	holdsTerm,
	matchesFailure,
} from "@memory-core/failure-signature";
import { describe, expect, it } from "vitest";

/** Checkout of the fixture failures. */
const CWD = "/home/dev/alpha";

/** Term texts of the signature of `output`. */
function terms(output: string): string[] {
	return failureSignature(output, CWD).map((term) => term.text);
}

describe("failureSignature", () => {
	it("takes codes, exception classes and paths without a line number", () => {
		expect(
			terms(
				"Exit code 1\nPaymentDeclinedError: PAY_4417 at src/valve/open.ts:12:5\n    code: 'ERR_VALVE_SHUT'",
			),
		).toEqual([
			"PAY_4417",
			"ERR_VALVE_SHUT",
			"PaymentDeclinedError",
			"src/valve/open.ts",
		]);
	});

	it.each([
		["--- FAIL: TestParsesRemote (0.00s)", "TestParsesRemote"],
		[
			"FAILED tests/test_remote.py::test_parses_remote - AssertionError",
			"test_parses_remote",
		],
		["test remote::parses_remote ... FAILED", "parses_remote"],
		[
			"(fail) remotes > parses a scp-like remote [0.12ms]",
			"parses a scp-like remote",
		],
		[
			" FAIL  test/a.test.ts > remotes > parses a scp-like remote",
			"parses a scp-like remote",
		],
		[" × parses a scp-like remote 12ms", "parses a scp-like remote"],
		["  ● remotes › parses a scp-like remote", "parses a scp-like remote"],
	])("takes the failed test name of %s", (line, name) => {
		expect(terms(line)).toContain(name);
	});

	it("gives a path inside the checkout its relative form, and drops other places", () => {
		expect(
			terms(
				`at run (${CWD}/src/run.ts:3:1)\nat load (/usr/lib/node/load.js:9)\nat x (node:internal/modules/run_main.js:1)\nat y (node_modules/zod/lib/types.js:4)\nat z (../other/secret.ts:1)\nsee https://example.com/docs/page.html`,
			),
		).toEqual(["src/run.ts"]);
	});

	it("marks a code that many failures share as common", () => {
		const signature = failureSignature(
			"TypeError: x\nENOENT: no such file\nerror TS2345: y\nsrc/index.ts(3,1)\nVALVE_SHUT",
			CWD,
		);
		expect(signature.filter((term) => !term.common)).toEqual([
			{ text: "VALVE_SHUT", common: false },
		]);
		expect(signature.map((term) => term.text)).toContain("TypeError");
	});

	it("gives nothing for a text that holds a secret", () => {
		expect(
			terms("ERR_VALVE_SHUT\npassword=hunter2-hunter2\nsrc/valve/open.ts"),
		).toEqual([]);
		expect(terms("ERR_VALVE_SHUT token: ABC_DEF_GHI")).toEqual([]);
	});

	it("drops the value after a secret label and an assignment", () => {
		expect(terms("unknown key AB_12\nNODE_ENV=test\nVALVE_SHUT")).toEqual([
			"VALVE_SHUT",
		]);
	});

	it("gives nothing for normal words, also in capitals", () => {
		expect(
			terms("ERROR EXPECTED Error: the UTF-8 file failed SHA-256\nFAIL\n"),
		).toEqual([]);
	});

	it("keeps at most eight terms, from the end of a long output", () => {
		const many = Array.from({ length: 30 }, (_, i) => `ERR_CASE_${i}`);
		expect(terms(many.join("\n"))).toHaveLength(8);
		expect(
			terms(`ERR_AT_START\n${"filler text\n".repeat(3_000)}ERR_AT_END`),
		).toEqual(["ERR_AT_END"]);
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
	const signature = [
		{ text: "ENOENT", common: true },
		{ text: "src/valve/open.ts", common: false },
	];
	/** Whether a snippet with `text` enters, with each term in `fresh` new. */
	const enters = (text: string, fresh = ["ENOENT", "src/valve/open.ts"]) =>
		matchesFailure(text, signature, new Set(fresh));

	it("needs a new term, and a second term for a common one", () => {
		expect(enters("On ENOENT, run the setup")).toBe(false);
		expect(enters("On ENOENT in src/valve/open.ts, run the setup")).toBe(true);
		expect(enters("src/valve/open.ts needs the flag")).toBe(true);
		expect(enters("src/valve/open.ts needs the flag", ["ENOENT"])).toBe(false);
		expect(enters("The valve needs the flag")).toBe(false);
	});
});
