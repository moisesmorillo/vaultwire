import {
	MemoryCaptureAnswerSchema,
	MemoryCaptureOutcomeSchema,
	MemoryErrorAnswerSchema,
	MemoryErrorSchema,
	MemoryHandshakeAnswerSchema,
	MemoryHandshakeResultSchema,
	MemoryRecallAnswerSchema,
	MemoryRecallResultSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** One canonical UUIDv7. */
const ID = "0193b2c4-1a2b-7abc-8def-0123456789aa";
/** Fixture epoch. */
const EPOCH = "e".repeat(32);
/** ETag in {@link EPOCH}. */
const ETAG = `"${EPOCH}.3"`;
/** A field that no released version knows. */
const NEW = { later_field: { nested: "later value" } };

/** One valid snippet. */
const SNIPPET = {
	memory_id: ID,
	scope: "project",
	scope_label: "github.com/example/repo",
	etag: ETAG,
	condition: "When a test fails",
	conclusion: "Run the generator.",
};

/** One valid recall result. */
const RECALL = {
	epoch: EPOCH,
	snippets: [SNIPPET],
	coverage: "complete",
	semantic_coverage: "complete",
};

/** One valid handshake result. */
const HANDSHAKE = {
	epoch: EPOCH,
	project_id: "a".repeat(32),
	scope_label: "github.com/example/repo",
};

/** Every answer with its Worker schema, its reader and one valid body. */
const ANSWERS = [
	[
		"handshake",
		MemoryHandshakeResultSchema,
		MemoryHandshakeAnswerSchema,
		HANDSHAKE,
	],
	["recall", MemoryRecallResultSchema, MemoryRecallAnswerSchema, RECALL],
	...[
		{ result: "created", memory_id: ID, etag: ETAG },
		{ result: "duplicate", memory_id: ID, etag: ETAG },
		{ result: "replaced", memory_id: ID, etag: ETAG, supersedes: ID },
		{ result: "retired" },
	].map(
		(body) =>
			[
				`capture ${body.result}`,
				MemoryCaptureOutcomeSchema,
				MemoryCaptureAnswerSchema,
				body,
			] as const,
	),
	[
		"conflict error",
		MemoryErrorSchema,
		MemoryErrorAnswerSchema,
		{ error: "conflict", message: "x", conflict_id: ID },
	],
	[
		"other error",
		MemoryErrorSchema,
		MemoryErrorAnswerSchema,
		{ error: "capped", message: "x", retry_after: 3 },
	],
] as const;

describe("memory answer readers", () => {
	it.each(ANSWERS)(
		"drops an unknown field of a %s answer, and the Worker schema refuses it",
		(_name, strict, reader, body) => {
			expect(reader.parse(body)).toEqual(body);
			expect(reader.parse({ ...body, ...NEW })).toEqual(body);
			expect(strict.safeParse({ ...body, ...NEW }).success).toBe(false);
		},
	);

	it.each(ANSWERS)(
		"refuses a %s answer with a missing field or a wrong type",
		(_name, _strict, reader, body) => {
			for (const field of Object.keys(body).filter(
				(name) => name !== "retry_after",
			)) {
				const { [field]: _removed, ...rest } = body as Record<string, unknown>;
				expect(reader.safeParse(rest).success, `without ${field}`).toBe(false);
				expect(
					reader.safeParse({ ...body, [field]: 7 }).success,
					`number in ${field}`,
				).toBe(false);
			}
		},
	);

	it("drops an unknown field of a snippet", () => {
		const body = { ...RECALL, snippets: [{ ...SNIPPET, ...NEW }] };
		expect(MemoryRecallAnswerSchema.parse(body)).toEqual(RECALL);
	});

	it("loses only the snippet with an unknown scope", () => {
		const other = { ...SNIPPET, ...NEW, scope: "team" };
		expect(
			MemoryRecallAnswerSchema.parse({
				...RECALL,
				snippets: [other, SNIPPET, other],
			}),
		).toEqual(RECALL);
	});

	it("still refuses a snippet with a wrong field, also with an unknown scope", () => {
		for (const scope of ["project", "team"])
			for (const wrong of [
				{ condition: 7 },
				{ etag: "3" },
				{ conclusion: "x".repeat(1_024) },
			])
				expect(
					MemoryRecallAnswerSchema.safeParse({
						...RECALL,
						snippets: [{ ...SNIPPET, scope, ...wrong }],
					}).success,
					`${scope} ${Object.keys(wrong)}`,
				).toBe(false);
	});

	it("reads an unknown coverage as the weakest known one", () => {
		expect(
			MemoryRecallAnswerSchema.parse({
				...RECALL,
				coverage: "sampled",
				semantic_coverage: "cached",
			}),
		).toEqual({
			...RECALL,
			coverage: "partial",
			semantic_coverage: "unavailable",
		});
	});

	it("refuses an unknown error code and an unknown capture result", () => {
		expect(
			MemoryErrorAnswerSchema.safeParse({ error: "later_code", message: "x" })
				.success,
		).toBe(false);
		expect(
			MemoryCaptureAnswerSchema.safeParse({ result: "merged", memory_id: ID })
				.success,
		).toBe(false);
	});
});
