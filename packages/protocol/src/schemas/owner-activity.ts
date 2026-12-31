/**
 * Owner activity contracts: a newest-first page of vault changes with the client of each change,
 * and the detail of one change with the texts that a diff needs. Only the configured owner reads
 * them. The texts are note content, so no log line and no measurement holds a value of these
 * shapes.
 * @packageDocumentation
 */
import { ClientIdSchema, ClientKindSchema } from "@protocol/schemas/auth";
import * as z from "zod";

/**
 * Bounds of the owner activity read. `pageEntries` is the largest page. `filterChars` is the
 * longest folder or path filter, in UTF-16 code units. `textBytes` is the largest note text that a
 * detail returns, in UTF-8 bytes (256 KiB). A larger text gives the `too_large` state.
 */
export const OWNER_ACTIVITY_LIMITS = {
	pageEntries: 100,
	filterChars: 512,
	textBytes: 262_144,
} as const;

/** Positive vault-global feed sequence of one change. */
const SeqSchema = z.number().int().positive().safe();
/** Unix millisecond timestamp of one change. */
const TimestampSchema = z.number().int().nonnegative().safe();
/**
 * Folder or path filter text, of 1 through {@link OWNER_ACTIVITY_LIMITS.filterChars} UTF-16 code
 * units. The server matches it literally, with no wildcard. A NUL character is refused, because no
 * path holds one and SQLite text functions stop at it. The parsed value is in Unicode
 * Normalization Form C, the form of each stored path.
 */
const FilterSchema = z
	.string()
	.min(1)
	.max(OWNER_ACTIVITY_LIMITS.filterChars)
	.refine((text) => !text.includes("\u0000"), "a filter holds no NUL character")
	.transform((text) => text.normalize("NFC"));

/** Whether `text` fits the detail byte limit, counted in UTF-8 bytes. */
function fitsTextLimit(text: string): boolean {
	// One UTF-16 code unit gives at most three UTF-8 bytes, so a short text needs no encoding.
	if (text.length * 3 <= OWNER_ACTIVITY_LIMITS.textBytes) return true;
	if (text.length > OWNER_ACTIVITY_LIMITS.textBytes) return false;
	return (
		new TextEncoder().encode(text).byteLength <= OWNER_ACTIVITY_LIMITS.textBytes
	);
}

/** Whole text of one note revision, at most {@link OWNER_ACTIVITY_LIMITS.textBytes} bytes. Never a cut text. */
const RevisionTextSchema = z
	.string()
	.refine(fitsTextLimit, "text is above the activity byte limit");

/**
 * One page request. `before` is an exclusive sequence cursor of the older direction: the page
 * holds the newest matches below it. `after` is an exclusive cursor of the newer direction: the
 * page holds the oldest matches above it. A request has at most one of them, and none for the
 * newest page. `limit` is the largest count of entries, from 1 through 100. `client` selects one
 * exact client ID, `path_prefix` selects one folder and its subfolders, and `query` selects the
 * paths that contain the text. The filters apply together.
 */
export const OwnerActivityPageRequestSchema = z
	.object({
		before: SeqSchema.optional(),
		after: SeqSchema.optional(),
		limit: z.number().int().min(1).max(OWNER_ACTIVITY_LIMITS.pageEntries),
		client: ClientIdSchema.optional(),
		path_prefix: FilterSchema.optional(),
		query: FilterSchema.optional(),
	})
	.strict()
	.refine(
		(request) => request.before === undefined || request.after === undefined,
		{ message: "a page has one direction", path: ["after"] },
	);

/**
 * Origin of a change that the owner made in the console, such as a memory record deletion. No
 * OAuth client has this ID. The `client` filter takes it to select those changes.
 */
export const OWNER_CONSOLE_CLIENT_ID = "owner-console";

/** Entries of a page when the browser route gets no `limit`. */
export const OWNER_ACTIVITY_DEFAULT_PAGE = 25;

/** A positive whole number in decimal digits, without a sign, a space or a leading zero. */
const DigitsSchema = z
	.string()
	.regex(/^[1-9]\d{0,15}$/)
	.transform(Number);

/**
 * Query of the browser route `GET /owner/api/v1/activity`. Each value arrives as text. The result
 * is an {@link OwnerActivityPageRequestSchema} value. An absent `limit` gives
 * {@link OWNER_ACTIVITY_DEFAULT_PAGE}. An unknown name is refused.
 */
export const OwnerActivityQuerySchema = z
	.object({
		before: DigitsSchema.optional(),
		after: DigitsSchema.optional(),
		limit: DigitsSchema.optional(),
		client: ClientIdSchema.optional(),
		path_prefix: FilterSchema.optional(),
		query: FilterSchema.optional(),
	})
	.strict()
	.transform((query) => ({
		...query,
		limit: query.limit ?? OWNER_ACTIVITY_DEFAULT_PAGE,
	}))
	.pipe(OwnerActivityPageRequestSchema);

/**
 * Client of one change. `name` is the registered name, or the raw `id` when the registry has no
 * name for it, which is the case for a removed client. `kind` is `null` for an unknown kind and
 * for a removed client.
 */
export const OwnerActivityClientSchema = z
	.object({
		id: ClientIdSchema,
		name: z.string().min(1),
		kind: ClientKindSchema.nullable(),
	})
	.strict();

/**
 * One vault change. `path` is the changed path, and for a rename it is the destination, with the
 * source in `from_path`. `rev` is the revision of `path` that the change made. `size` (bytes) and
 * `kind` come from that revision and are both `null` when retention removed it. `origin` is
 * `owner_console` for a change that the owner made in the console, with a `null` client, and
 * `client` for a change of an OAuth client.
 */
export const OwnerActivityEntrySchema = z
	.object({
		seq: SeqSchema,
		at: TimestampSchema,
		op: z.enum(["put", "delete", "rename"]),
		path: z.string().min(1),
		from_path: z.string().min(1).nullable(),
		rev: z.number().int().positive().safe(),
		size: z.number().int().nonnegative().safe().nullable(),
		kind: z.enum(["text", "blob"]).nullable(),
		origin: z.enum(["client", "owner_console"]),
		client: OwnerActivityClientSchema.nullable(),
	})
	.strict()
	.superRefine((entry, ctx) => {
		if ((entry.origin === "owner_console") !== (entry.client === null))
			ctx.addIssue({
				code: "custom",
				path: ["client"],
				message: "only an owner console change has no client",
			});
		if ((entry.size === null) !== (entry.kind === null))
			ctx.addIssue({
				code: "custom",
				path: ["size"],
				message: "size and kind come from the same revision",
			});
	});

/**
 * One page, newest first. `next_before` is the cursor of the next older page, or `null` when the
 * feed has no older change. A page can hold fewer entries than the limit, or none, and still have
 * a cursor, because the server examines a bounded range of the feed for each page.
 * `floor_reached` is true when the feed ended at changes that retention removed.
 * `next_after` is the cursor of the next newer page, or `null` when the feed has no newer change.
 * It is absent only in an answer of a server from before the newer direction existed.
 */
export const OwnerActivityPageSchema = z
	.object({
		entries: z
			.array(OwnerActivityEntrySchema)
			.max(OWNER_ACTIVITY_LIMITS.pageEntries),
		next_before: SeqSchema.nullable(),
		next_after: SeqSchema.nullable().optional(),
		floor_reached: z.boolean(),
	})
	.strict()
	.superRefine((page, ctx) => {
		if (page.floor_reached && page.next_before !== null)
			ctx.addIssue({
				code: "custom",
				path: ["floor_reached"],
				message: "the floor ends the feed",
			});
		const ordered = page.entries.every(
			(entry, index) =>
				index === 0 || entry.seq < (page.entries[index - 1]?.seq ?? 0),
		);
		if (!ordered)
			ctx.addIssue({
				code: "custom",
				path: ["entries"],
				message: "entries must be newest first",
			});
	});

/** Detail request for the change at one feed sequence. */
export const OwnerActivityDetailRequestSchema = z
	.object({ seq: SeqSchema })
	.strict();

/**
 * Closed state of the texts of one change. Each text is whole, never cut.
 *
 * - `text`: both revisions are text. `before` is the predecessor and `after` is the new revision.
 * - `created`: the path had no live predecessor. Only `after` exists.
 * - `deleted`: the change removed a live text. Only `before` exists.
 * - `renamed_only`: a rename kept the content hash, so there is no text change.
 * - `binary`: a revision is a blob, which has no inline text.
 * - `too_large`: a text is above {@link OWNER_ACTIVITY_LIMITS.textBytes}.
 * - `predecessor_pruned`: retention removed the predecessor revision.
 * - `revision_pruned`: retention removed the revision of the change.
 * - `already_absent`: a delete found no live content at the path, so it removed no text.
 */
export const OwnerActivityDiffSchema = z.discriminatedUnion("state", [
	z
		.object({
			state: z.literal("text"),
			before: RevisionTextSchema,
			after: RevisionTextSchema,
		})
		.strict(),
	z.object({ state: z.literal("created"), after: RevisionTextSchema }).strict(),
	z
		.object({ state: z.literal("deleted"), before: RevisionTextSchema })
		.strict(),
	z.object({ state: z.literal("renamed_only") }).strict(),
	z.object({ state: z.literal("binary") }).strict(),
	z.object({ state: z.literal("too_large") }).strict(),
	z.object({ state: z.literal("predecessor_pruned") }).strict(),
	z.object({ state: z.literal("revision_pruned") }).strict(),
	z.object({ state: z.literal("already_absent") }).strict(),
]);

/** One change and the state of its texts. */
export const OwnerActivityDetailSchema = z
	.object({ entry: OwnerActivityEntrySchema, diff: OwnerActivityDiffSchema })
	.strict();

/** Validated page request of the owner activity read. */
export type OwnerActivityPageRequest = z.infer<
	typeof OwnerActivityPageRequestSchema
>;
/** Client of one activity entry, with the raw ID as the name fallback. */
export type OwnerActivityClient = z.infer<typeof OwnerActivityClientSchema>;
/** One vault change of the owner activity feed. */
export type OwnerActivityEntry = z.infer<typeof OwnerActivityEntrySchema>;
/** One newest-first page of the owner activity feed. */
export type OwnerActivityPage = z.infer<typeof OwnerActivityPageSchema>;
/** Validated detail request of one change. */
export type OwnerActivityDetailRequest = z.infer<
	typeof OwnerActivityDetailRequestSchema
>;
/** Closed text state of one change. */
export type OwnerActivityDiff = z.infer<typeof OwnerActivityDiffSchema>;
/** One change with the state of its texts. */
export type OwnerActivityDetail = z.infer<typeof OwnerActivityDetailSchema>;
