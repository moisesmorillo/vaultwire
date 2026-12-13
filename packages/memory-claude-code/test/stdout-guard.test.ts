import { guardStandardOutput } from "@memory-claude-code/stdout-guard";
import { describe, expect, it } from "vitest";

describe("guardStandardOutput", () => {
	it("sends every standard output method of console to its error method", () => {
		const lines: unknown[][] = [];
		const target = {
			error: (...args: unknown[]) => {
				lines.push(args);
			},
			log: (..._args: unknown[]) => {
				throw new Error("stdout");
			},
			info: (..._args: unknown[]) => {},
			debug: (..._args: unknown[]) => {},
			trace: (..._args: unknown[]) => {},
			dir: (..._args: unknown[]) => {},
			table: (..._args: unknown[]) => {},
		};
		guardStandardOutput(target);
		target.log("a");
		target.info("b");
		target.debug("c");
		expect(lines).toEqual([["a"], ["b"], ["c"]]);
	});
});
