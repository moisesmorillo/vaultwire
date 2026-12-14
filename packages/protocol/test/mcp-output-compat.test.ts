import { toAdditiveOutputJsonSchema } from "@protocol/schemas/mcp";
import * as protocol from "@vaultwire/protocol";
import {
	McpBeginAttachmentUploadOutputSchema,
	McpHistoryOutputSchema,
	McpListAttachmentsOutputSchema,
	McpListBasesOutputSchema,
	McpListNotesOutputSchema,
	McpMutationOutputToolSchema,
	McpPartialEditOutputSchema,
	McpPartialEditOutputToolSchema,
	McpQueryNotesOutputSchema,
	McpReadAttachmentOutputSchema,
	McpReadBaseOutputSchema,
	McpReadNoteOutputSchema,
	McpReadNotesOutputSchema,
	McpReadSectionOutputSchema,
	McpSearchNotesOutputSchema,
	McpUploadAttachmentOutputSchema,
	McpValidateBaseOutputSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/** Every published MCP output schema, by export name. Each one must stay open for additive fields. */
const OUTPUT_SCHEMAS: Record<string, unknown> = {
	McpBeginAttachmentUploadOutputSchema,
	McpHistoryOutputSchema,
	McpListAttachmentsOutputSchema,
	McpListBasesOutputSchema,
	McpListNotesOutputSchema,
	McpMutationOutputToolSchema,
	McpPartialEditOutputToolSchema,
	McpQueryNotesOutputSchema,
	McpReadAttachmentOutputSchema,
	McpReadBaseOutputSchema,
	McpReadNoteOutputSchema,
	McpReadNotesOutputSchema,
	McpReadSectionOutputSchema,
	McpSearchNotesOutputSchema,
	McpUploadAttachmentOutputSchema,
	McpValidateBaseOutputSchema,
};

/** Canonical epoch of the synthetic receipts. */
const EPOCH = "0123456789abcdef0123456789abcdef";
/** Canonical ETag at revision 4 of the synthetic receipts. */
const ETAG = `"${EPOCH}.4"`;

/**
 * Walk a JSON Schema document and return the JSON pointer of every node that closes an object
 * with `additionalProperties: false`, at any depth (properties, items, unions, `$defs`).
 */
function closedObjectPaths(node: unknown, pointer = ""): string[] {
	if (Array.isArray(node))
		return node.flatMap((child, index) =>
			closedObjectPaths(child, `${pointer}/${index}`),
		);
	if (typeof node !== "object" || node === null) return [];
	const own =
		"additionalProperties" in node && node.additionalProperties === false
			? [pointer || "/"]
			: [];
	return [
		...own,
		...Object.entries(node).flatMap(([key, child]) =>
			closedObjectPaths(child, `${pointer}/${key}`),
		),
	];
}

/** Return the JSON Schema projections that the protocol package publishes as tool input schemas. */
function inputToolSchemas(): [string, unknown][] {
	return Object.entries(protocol).filter(
		([name]) => /^Mcp\w+ToolSchema$/.test(name) && !name.includes("Output"),
	);
}

describe("additive MCP output schemas", () => {
	it("publishes every output schema export in the compatibility list", () => {
		const published = Object.entries(protocol)
			.filter(
				([name, value]) =>
					/^Mcp\w+Output(Tool)?Schema$/.test(name) &&
					!(value instanceof z.ZodType),
			)
			.map(([name]) => name)
			.sort();
		expect(published).toEqual(Object.keys(OUTPUT_SCHEMAS).sort());
	});

	it.each(Object.entries(OUTPUT_SCHEMAS))(
		"%s allows unknown properties at every object level",
		(_name, schema) => {
			expect(closedObjectPaths(schema)).toEqual([]);
		},
	);

	it.each(Object.entries(OUTPUT_SCHEMAS))(
		"%s contains no oneOf, because opened oneOf branches can overlap",
		(_name, schema) => {
			expect(JSON.stringify(schema)).not.toContain('"oneOf"');
		},
	);

	it("keeps a record value schema in the published query_notes output", () => {
		const rows = McpQueryNotesOutputSchema.properties?.rows;
		expect(rows).toMatchObject({
			items: {
				properties: {
					properties: { type: "object", additionalProperties: {} },
				},
			},
		});
	});

	it("opens nested, union, and definition objects and keeps record value schemas", () => {
		const Leaf = z
			.object({ id: z.string() })
			.strict()
			.meta({ id: "OutputCompatLeaf" });
		const schema = z
			.object({
				nested: z.object({ leaf: Leaf }).strict(),
				choice: z.union([
					z.object({ ok: z.literal(true), leaf: Leaf }).strict(),
					z.object({ ok: z.literal(false) }).strict(),
				]),
				counts: z.record(z.string(), z.number()),
			})
			.strict();
		const projected = toAdditiveOutputJsonSchema(schema);
		expect(closedObjectPaths(projected)).toEqual([]);
		expect(Object.keys(projected.$defs ?? {})).toEqual(["OutputCompatLeaf"]);
		expect(projected.properties?.counts).toMatchObject({
			type: "object",
			additionalProperties: { type: "number" },
		});
		expect(closedObjectPaths(z.toJSONSchema(schema)).length).toBeGreaterThan(4);
		expect(
			schema.safeParse({
				nested: { leaf: { id: "a", extra: 1 } },
				choice: { ok: false },
				counts: {},
			}).success,
		).toBe(false);
	});

	it("opens a strict object that zod also reuses as the parent of a described or identified copy", () => {
		/** Strict object that zod records as the parent of each copy below. */
		const Shared = z.object({ id: z.string() }).strict();
		/** Uses `Shared` once as is and once as a described copy. */
		const Described = z
			.object({ a: Shared, b: Shared.describe("described copy") })
			.strict();
		/** Uses `Shared` once as is and once as a copy with a registry id. */
		const Identified = z
			.object({ a: Shared, b: Shared.meta({ id: "OutputCompatShared" }) })
			.strict();
		/** Uses property names that are also JSON Schema keywords. */
		const KeywordNames = z
			.object({
				properties: z.object({ items: Shared }).strict(),
				not: z.array(Shared),
			})
			.strict();
		for (const schema of [Described, Identified, KeywordNames]) {
			expect(closedObjectPaths(z.toJSONSchema(schema)).length).toBeGreaterThan(
				1,
			);
			expect(closedObjectPaths(toAdditiveOutputJsonSchema(schema))).toEqual([]);
		}
		expect(toAdditiveOutputJsonSchema(Described).properties?.b).toMatchObject({
			description: "described copy",
		});
	});

	it.each(inputToolSchemas())(
		"%s keeps a strict top-level input object",
		(_name, schema) => {
			expect(schema).toMatchObject({
				type: "object",
				additionalProperties: false,
			});
		},
	);

	it("finds the input tool schemas", () => {
		expect(inputToolSchemas().length).toBeGreaterThan(20);
	});

	it("keeps the Zod result schema strict at the top level and in nested objects", () => {
		const region = { offset: 0, length: 1, text: "x", before: "", after: "" };
		const receipt = {
			epoch: EPOCH,
			etag: ETAG,
			changes: [{ edit_index: 0, match_count: 1, regions: [region] }],
		};
		expect(McpPartialEditOutputSchema.safeParse(receipt).success).toBe(true);
		expect(
			McpPartialEditOutputSchema.safeParse({ ...receipt, extra: 1 }).success,
		).toBe(false);
		expect(
			McpPartialEditOutputSchema.safeParse({
				...receipt,
				changes: [
					{
						edit_index: 0,
						match_count: 1,
						regions: [{ ...region, extra: 1 }],
					},
				],
			}).success,
		).toBe(false);
	});
});
