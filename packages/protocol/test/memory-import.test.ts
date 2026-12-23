import {
	MemoryImportItemSchema,
	MemoryImportStageAnswerSchema,
	MemoryImportStageOutcomeSchema,
	MemoryImportStageRequestSchema,
} from "@protocol/index";
import { expect, it } from "vitest";

/** One item at the combined UTF-8 text limit. */
const item = {
	schema_version: 1,
	kind: "incident",
	condition: "ab",
	learning: "é".repeat(511),
	origin: "a".repeat(32),
	scope_hint: "general",
};
it("accepts only clean candidate text, a slug and a hint without destination authority", () => {
	const body = { session: "session-0001", epoch: "a".repeat(32), item };
	expect(MemoryImportStageRequestSchema.parse(body)).toEqual(body);
	expect(
		MemoryImportStageRequestSchema.safeParse({ ...body, key: "x" }).success,
	).toBe(false);
	for (const fields of [
		{ learning: `${item.learning}a` },
		{ condition: "\r" },
		{ origin: "a".repeat(33) },
		{ origin: "-store" },
		{ origin: "A" },
		{ scope_hint: "vault" },
		{ source: "a" },
		{ path: "a" },
		{ evidence: [] },
		{ memory_id: "id" },
		{ schema_version: 2 },
	])
		expect(
			MemoryImportItemSchema.safeParse({ ...item, ...fields }).success,
		).toBe(false);
});
it("strips future reply fields only in the reader and rejects unknown results", () => {
	for (const answer of [
		{
			result: "staged",
			item_id: "0193b2c4-1a2b-7abc-8def-0123456789aa",
			expires_at: 1234,
		},
		{ result: "duplicate" },
		{ result: "retired" },
	]) {
		const later = { ...answer, future: true };
		expect(MemoryImportStageOutcomeSchema.safeParse(later).success).toBe(false);
		expect(MemoryImportStageAnswerSchema.parse(later)).toEqual(answer);
	}
	expect(
		MemoryImportStageAnswerSchema.safeParse({ result: "published" }).success,
	).toBe(false);
	expect(
		MemoryImportStageAnswerSchema.safeParse({ result: "staged" }).success,
	).toBe(false);
});
