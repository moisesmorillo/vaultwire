/**
 * Readers of the memory answers, for the host packages. A host package of one version must read
 * the answers of a later Worker, so a reader drops each field that it does not know. The Worker
 * checks its own answers with the strict schemas of `memory.ts`. Each reader comes from its strict
 * schema, so a known field has one definition. A missing field or a wrong type still fails.
 * @packageDocumentation
 */
import {
	MEMORY_RECALL_MAX_SNIPPETS,
	MemoryCaptureOutcomeSchema,
	MemoryErrorSchema,
	MemoryHandshakeResultSchema,
	MemoryRecallResultSchema,
	MemorySnippetSchema,
} from "@protocol/schemas/memory";
import * as z from "zod";

/** Reader of {@link MemoryHandshakeResultSchema}. */
export const MemoryHandshakeAnswerSchema = MemoryHandshakeResultSchema.strip();

/** One snippet with a known scope. */
const KnownSnippet = MemorySnippetSchema.strip();

/**
 * A snippet whose scope is a later value, because {@link KnownSnippet} comes first in the union.
 * Its other fields must be valid. It becomes `null`, because a host cannot tell the model how far
 * such a record applies.
 */
const LaterScopeSnippet = z
	.object({ ...MemorySnippetSchema.shape, scope: z.string() })
	.refine(
		(snippet) =>
			KnownSnippet.safeParse({ ...snippet, scope: "project" }).success,
	)
	.transform(() => null);

/**
 * Reader of {@link MemoryRecallResultSchema}. It loses only a snippet with an unknown scope. An
 * unknown coverage value reads as the weakest known one: `partial`, or `unavailable` for the
 * semantic path.
 */
export const MemoryRecallAnswerSchema = z.object({
	...MemoryRecallResultSchema.shape,
	snippets: z
		.array(z.union([KnownSnippet, LaterScopeSnippet]))
		.max(MEMORY_RECALL_MAX_SNIPPETS)
		.transform((snippets) => snippets.filter((snippet) => snippet !== null)),
	coverage: z.union([
		MemoryRecallResultSchema.shape.coverage,
		z.string().transform(() => "partial" as const),
	]),
	semantic_coverage: z.union([
		MemoryRecallResultSchema.shape.semantic_coverage,
		z.string().transform(() => "unavailable" as const),
	]),
});

/** Members of the capture outcome, in the order of {@link MemoryCaptureOutcomeSchema}. */
const [created, duplicate, replaced, retired] =
	MemoryCaptureOutcomeSchema.options;

/**
 * Reader of {@link MemoryCaptureOutcomeSchema}. An unknown `result` fails, because a host cannot
 * tell whether the Worker wrote the fact. The host then keeps that one entry.
 */
export const MemoryCaptureAnswerSchema = z.discriminatedUnion("result", [
	created.strip(),
	duplicate.strip(),
	replaced.strip(),
	retired.strip(),
]);

/** Members of the error body, in the order of {@link MemoryErrorSchema}. */
const [conflict, refusal] = MemoryErrorSchema.options;

/**
 * Reader of {@link MemoryErrorSchema}. An unknown code fails, so a host acts on the HTTP status
 * alone and never shows the code.
 */
export const MemoryErrorAnswerSchema = z.union([
	conflict.strip(),
	refusal.strip(),
]);
