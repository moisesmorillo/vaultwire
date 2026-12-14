import {
	isMemoryIdentifier,
	MEMORY_QUERY_MAX_TERMS,
	memoryQueryTerms,
} from "@protocol/codecs/memory-query";
import { describe, expect, it } from "vitest";

describe("isMemoryIdentifier", () => {
	it.each([
		"normalizeGitRemote",
		"MemoryRecallResult",
		"memory_registry",
		"MEMORY_ENABLED",
		"env.MEMORY_ENABLED",
		"--budget-ms",
		"OAB-76",
		"OAB-76.4",
		"ENOENT",
		"TS2345",
		"apps/worker/src/transport/memory.ts",
		"memory.ts",
	])("accepts %s", (term) => {
		expect(isMemoryIdentifier(term)).toBe(true);
	});

	it.each([
		"memory",
		"recall",
		"configuración",
		"Memory",
		"OAB",
		"",
	])("refuses %s", (term) => {
		expect(isMemoryIdentifier(term)).toBe(false);
	});
});

describe("memoryQueryTerms", () => {
	it("splits on white space, trims punctuation and marks identifiers", () => {
		expect(memoryQueryTerms("  (OAB-76), recall\tmemory_registry.  ")).toEqual(
			[
				{ text: "OAB-76", identifier: true },
				{ text: "recall", identifier: false },
				{ text: "memory_registry", identifier: true },
			],
		);
	});

	it("normalizes to NFC", () => {
		const decomposed = "configuración";
		expect(memoryQueryTerms(decomposed)).toEqual([
			{ text: "configuración", identifier: false },
		]);
	});

	it("drops case-insensitive duplicates and keeps the first form", () => {
		expect(memoryQueryTerms("Recall recall RECALL")).toEqual([
			{ text: "Recall", identifier: false },
		]);
	});

	it("keeps identifiers that differ only in case", () => {
		expect(
			memoryQueryTerms("MEMORY_ENABLED memory_enabled").map((t) => t.text),
		).toEqual(["MEMORY_ENABLED", "memory_enabled"]);
	});

	it(`keeps at most ${MEMORY_QUERY_MAX_TERMS} terms`, () => {
		const query = Array.from({ length: 40 }, (_, i) => `word${i}x`).join(" ");
		expect(memoryQueryTerms(query)).toHaveLength(MEMORY_QUERY_MAX_TERMS);
	});

	it("returns no term for punctuation only", () => {
		expect(memoryQueryTerms(" ... ¿? ")).toEqual([]);
	});
});
