import { FullTextContentSchema } from "@protocol/schemas/content";
import { z } from "zod";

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
