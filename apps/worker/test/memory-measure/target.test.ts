import { parseMeasureOptions } from "@worker-tooling/memory-measure/options";
import { describe, expect, it } from "vitest";

describe("measurement target options", () => {
	it("defaults to the local Worker", () => {
		expect(parseMeasureOptions([]).target).toEqual({ kind: "local" });
		expect(parseMeasureOptions(["--target", "local"]).target).toEqual({
			kind: "local",
		});
	});

	it("refuses a live target without --confirm-live", () => {
		expect(() =>
			parseMeasureOptions(["--target", "https://memory.example.test"]),
		).toThrow(/--confirm-live/);
	});

	it("accepts a bare HTTPS origin with --confirm-live", () => {
		expect(
			parseMeasureOptions([
				"--target",
				"https://memory.example.test",
				"--confirm-live",
			]).target,
		).toEqual({ kind: "live", origin: "https://memory.example.test" });
	});

	it("refuses a target that is not a bare HTTPS origin", () => {
		for (const target of [
			"http://memory.example.test",
			"https://memory.example.test/path",
			"https://user:secret@memory.example.test",
			"https://memory.example.test?x=1",
			"memory.example.test",
		])
			expect(() =>
				parseMeasureOptions(["--target", target, "--confirm-live"]),
			).toThrow();
	});

	it("refuses an unknown option and a missing value", () => {
		expect(() => parseMeasureOptions(["--turns", "10"])).toThrow();
		expect(() => parseMeasureOptions(["--out"])).toThrow();
	});

	it("uses the loopback network by default and refuses an unknown one", () => {
		expect(parseMeasureOptions([]).network).toBe("loopback");
		expect(parseMeasureOptions(["--network", "delayed"]).network).toBe(
			"delayed",
		);
		expect(() => parseMeasureOptions(["--network", "slow"])).toThrow(
			/--network/,
		);
	});

	it("refuses the delayed network on a live target", () => {
		expect(() =>
			parseMeasureOptions([
				"--network",
				"delayed",
				"--target",
				"https://memory.example.test",
				"--confirm-live",
			]),
		).toThrow(/local/);
	});

	it("runs a late index only on the local loopback target", () => {
		expect(parseMeasureOptions([]).index).toBe("none");
		expect(parseMeasureOptions(["--index", "late"]).index).toBe("late");
		for (const argv of [
			["--index", "soon"],
			["--index", "late", "--network", "delayed"],
			[
				"--index",
				"late",
				"--target",
				"https://memory.example.test",
				"--confirm-live",
			],
		])
			expect(() => parseMeasureOptions(argv)).toThrow(/--index/);
	});

	it("reads the report folder", () => {
		expect(parseMeasureOptions(["--out", "/tmp/report"]).out).toBe(
			"/tmp/report",
		);
	});
});
