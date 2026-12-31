import { FullTextContentSchema } from "@protocol/schemas/content";
import * as z from "zod";

/**
 * Upper bound, in UTF-8 bytes, of the canonical JSON identity of one server-computed note edit.
 * The identity is the admission payload of an `edit` command, so this bound is also its intent size limit.
 */
export const MAX_NOTE_EDIT_IDENTITY_BYTES = 1_000_000;

/** Most ordered replacements that one `replace` edit may apply in one revision. */
export const MAX_NOTE_REPLACEMENTS = 50;

/**
 * One exact, code-unit replacement inside the current note text.
 * `old_string` must be non-empty and differ from `new_string`, so every accepted item changes the text.
 * Without `replace_all`, the item fails unless `old_string` occurs exactly once.
 */
export const NoteReplacementSchema = z
	.object({
		old_string: FullTextContentSchema,
		new_string: FullTextContentSchema,
		replace_all: z.boolean().optional(),
	})
	.strict()
	.superRefine((replacement, ctx) => {
		if (replacement.old_string.length === 0)
			ctx.addIssue({ code: "custom", message: "old_string must not be empty" });
		if (replacement.old_string === replacement.new_string)
			ctx.addIssue({
				code: "custom",
				message: "old_string and new_string must differ",
			});
	});

/** A `YYYY-MM-DD` date that names a real proleptic Gregorian calendar day. */
export const TaskDateSchema = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return (
			!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
		);
	}, "not a calendar date");

/** Obsidian block identifier without its leading `^`: ASCII letters, digits and hyphens. */
export const TaskBlockIdSchema = z
	.string()
	.regex(/^[A-Za-z0-9-]{1,64}$/, "block id must use letters, digits or '-'");

/**
 * Task description selector. The schema trims the value.
 * The matcher removes the list marker, checkbox, done date and block id from each task.
 * The trimmed rest must equal this value exactly, with case.
 */
export const TaskTextSchema = z.string().trim().min(1).max(1024);

/** Select one task list item by its exact description text or by its trailing block id. */
export const TaskSelectorSchema = z.union([
	z.object({ text: TaskTextSchema }).strict(),
	z.object({ block_id: TaskBlockIdSchema }).strict(),
]);

/**
 * Server-computed change applied by the Durable Object to the current text at the exact observed ETag.
 * `replace` applies ordered exact replacements all-or-nothing. `set_task` toggles one task checkbox
 * and its Tasks-plugin done date. Without `date`, the Durable Object uses the UTC date at publication.
 * New edit kinds extend this union without changing the command envelope.
 */
export const NoteEditSchema = z
	.discriminatedUnion("kind", [
		z
			.object({
				kind: z.literal("replace"),
				replacements: z
					.array(NoteReplacementSchema)
					.min(1)
					.max(MAX_NOTE_REPLACEMENTS),
			})
			.strict(),
		z
			.object({
				kind: z.literal("set_task"),
				selector: TaskSelectorSchema,
				done: z.boolean(),
				date: TaskDateSchema.optional(),
			})
			.strict(),
	])
	.superRefine((edit, ctx) => {
		if (noteEditIdentityBytes(edit).byteLength > MAX_NOTE_EDIT_IDENTITY_BYTES)
			ctx.addIssue({
				code: "custom",
				message: "edit input too large",
				params: { failure: "text_too_large" },
			});
	});

/** Validated server-computed note edit. */
export type NoteEdit = z.infer<typeof NoteEditSchema>;

/**
 * Canonical UTF-8 identity bytes of one edit: JSON with a fixed member order per kind.
 * Optional members that are absent stay absent, so equal requests always give equal bytes and the
 * same idempotency fingerprint.
 */
export function noteEditIdentityBytes(edit: NoteEdit): Uint8Array {
	const canonical =
		edit.kind === "replace"
			? {
					kind: edit.kind,
					replacements: edit.replacements.map((item) => ({
						old_string: item.old_string,
						new_string: item.new_string,
						replace_all: item.replace_all ?? false,
					})),
				}
			: {
					kind: edit.kind,
					selector:
						"text" in edit.selector
							? { text: edit.selector.text }
							: { block_id: edit.selector.block_id },
					done: edit.done,
					...(edit.date === undefined ? {} : { date: edit.date }),
				};
	return new TextEncoder().encode(JSON.stringify(canonical));
}

/** Most regions that one change entry keeps. The entry still counts every match. */
export const MAX_EDIT_CHANGE_REGIONS_PER_EDIT = 16;

/** Most regions that all change entries of one operation keep together. */
export const MAX_EDIT_CHANGE_REGIONS = 64;

/** Most Unicode code points in one region's `before`, `text`, and `after` together. */
export const MAX_EDIT_CHANGE_REGION_CODE_POINTS = 512;

/** Most UTF-8 bytes of the serialized JSON of all change entries of one operation. */
export const MAX_EDIT_CHANGES_BYTES = 16_384;

/** Count Unicode code points; a surrogate pair counts once and a lone surrogate counts once. */
function codePointCount(value: string): number {
	let count = 0;
	for (const _ of value) count += 1;
	return count;
}

/**
 * One changed range of the final note, with a bounded context window.
 * `offset` and `length` are UTF-16 code units in the published note, the units of `read_note`.
 * `text` is the range text, or a prefix of it when the entry is `truncated`. A deletion is a
 * zero-length range with empty `text`. `before` and `after` are the text right before the range
 * start and right after the range end. The three strings hold at most 512 code points together.
 */
export const EditChangeRegionSchema = z
	.object({
		offset: z.number().int().nonnegative().safe(),
		length: z.number().int().nonnegative().safe(),
		text: z.string(),
		before: z.string(),
		after: z.string(),
	})
	.strict()
	.superRefine((region, ctx) => {
		if (region.text.length > region.length)
			ctx.addIssue({
				code: "custom",
				message: "region text is longer than its range",
			});
		if (
			codePointCount(region.before) +
				codePointCount(region.text) +
				codePointCount(region.after) >
			MAX_EDIT_CHANGE_REGION_CODE_POINTS
		)
			ctx.addIssue({ code: "custom", message: "region is too large" });
	});

/**
 * Evidence for one edit of a partial-edit operation. `edit_index` is the zero-based edit
 * position; `match_count` counts every match, also the ones without a kept region.
 * `truncated` marks an entry that lost a region or part of a region text to a limit.
 * `superseded` marks an entry whose kept text a later edit of the same operation changed;
 * such an entry keeps no regions, and the agent must read the note to verify it.
 */
export const EditChangeSchema = z
	.object({
		edit_index: z
			.number()
			.int()
			.nonnegative()
			.max(MAX_NOTE_REPLACEMENTS - 1),
		match_count: z.number().int().min(1).safe(),
		regions: z
			.array(EditChangeRegionSchema)
			.max(MAX_EDIT_CHANGE_REGIONS_PER_EDIT),
		truncated: z.literal(true).optional(),
		superseded: z.literal(true).optional(),
	})
	.strict()
	.superRefine((change, ctx) => {
		if (change.superseded === true && change.regions.length > 0)
			ctx.addIssue({
				code: "custom",
				message: "a superseded entry keeps no regions",
			});
		if (change.regions.length > change.match_count)
			ctx.addIssue({
				code: "custom",
				message: "an entry keeps more regions than matches",
			});
	});

/**
 * Bounded change evidence of one committed partial edit, one entry for each edit in order.
 * It is evidence, not full verification: all entries keep at most 64 regions, and the
 * serialized JSON is at most 16 KiB of UTF-8.
 */
export const EditChangesSchema = z
	.array(EditChangeSchema)
	.min(1)
	.max(MAX_NOTE_REPLACEMENTS)
	.superRefine((changes, ctx) => {
		if (changes.some((change, index) => change.edit_index !== index))
			ctx.addIssue({
				code: "custom",
				message: "entries must follow the edit order",
			});
		const regions = changes.reduce(
			(total, change) => total + change.regions.length,
			0,
		);
		if (regions > MAX_EDIT_CHANGE_REGIONS)
			ctx.addIssue({ code: "custom", message: "too many change regions" });
		if (
			new TextEncoder().encode(JSON.stringify(changes)).byteLength >
			MAX_EDIT_CHANGES_BYTES
		)
			ctx.addIssue({ code: "custom", message: "change evidence too large" });
	});

/** One changed range of the final note with its context window. */
export type EditChangeRegion = z.infer<typeof EditChangeRegionSchema>;
/** Evidence for one edit of a partial-edit operation. */
export type EditChange = z.infer<typeof EditChangeSchema>;
/** Bounded change evidence of one committed partial edit. */
export type EditChanges = z.infer<typeof EditChangesSchema>;
