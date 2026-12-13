import { Readable } from "node:stream";
import {
	MAX_INPUT_BYTES,
	readLimitedInput,
	runHookProcess,
} from "@memory-codex/hook-runner";
import { describe, expect, it } from "vitest";

/** Dependencies of one hook process that log each step in `steps`. */
function loggingSteps(
	steps: string[],
	output: { systemMessage: string } | undefined,
	fail?: "handle",
) {
	return {
		readInput: async () => {
			steps.push("read");
			return "{}";
		},
		handle: async (input: string) => {
			steps.push(`handle ${input}`);
			if (fail === "handle") throw new Error("boom");
			return output;
		},
		write: async (text: string) => {
			steps.push(`write ${text}`);
		},
		afterWrite: async () => {
			steps.push("after write");
		},
		settleFlush: async () => {
			steps.push("settle flush");
		},
		settleRefresh: async () => {
			steps.push("settle refresh");
		},
	};
}

describe("runHookProcess", () => {
	it("writes the output before the deferred work and the settle waits, flush first", async () => {
		const steps: string[] = [];
		await runHookProcess(loggingSteps(steps, { systemMessage: "hi" }));
		expect(steps).toEqual([
			"read",
			"handle {}",
			'write {"systemMessage":"hi"}\n',
			"after write",
			"settle flush",
			"settle refresh",
		]);
	});

	it("writes nothing for no output or a failure, and still settles", async () => {
		for (const [output, fail] of [
			[undefined, undefined],
			[{ systemMessage: "x" }, "handle"],
		] as const) {
			const steps: string[] = [];
			await runHookProcess(loggingSteps(steps, output, fail));
			expect(steps.at(-2)).toBe("settle flush");
			expect(steps.at(-1)).toBe("settle refresh");
			expect(steps.some((step) => step.startsWith("write"))).toBe(false);
		}
	});

	it("does not handle an input over the cap", async () => {
		const steps: string[] = [];
		const deps = loggingSteps(steps, { systemMessage: "x" });
		await runHookProcess({ ...deps, readInput: async () => undefined });
		expect(steps).toEqual(["after write", "settle flush", "settle refresh"]);
	});
});

describe("readLimitedInput", () => {
	it("reads an input up to the 4 MiB cap and refuses a larger one", async () => {
		expect(MAX_INPUT_BYTES).toBe(4 * 1024 * 1024);
		const atCap = Buffer.alloc(MAX_INPUT_BYTES, "a");
		expect(
			(
				await readLimitedInput(
					Readable.from([atCap.subarray(0, 10), atCap.subarray(10)]),
				)
			)?.length,
		).toBe(MAX_INPUT_BYTES);
		expect(
			await readLimitedInput(Readable.from([atCap, Buffer.from("b")])),
		).toBeUndefined();
	});
});
