import {
	AppendUnderHeadingRequestSchema,
	encodeFileFailure,
	FileFailureSchema,
	FOLDER_GUIDE_LIMITS,
	FolderGuideSchema,
	GuideReadOptionsSchema,
	GuideTokenSchema,
	GuideTokensInputSchema,
	McpAppendToNoteInputSchema,
	McpCreateBaseInputSchema,
	McpCreateNoteInputSchema,
	McpDeleteBaseInputSchema,
	McpDeleteNoteInputSchema,
	McpReadBaseResultSchema,
	McpReadNoteResultSchema,
	McpReadNotesItemResultSchema,
	McpReadSectionResultSchema,
	McpReplaceInNoteInputSchema,
	McpRestoreNoteInputSchema,
	McpSetTaskInputSchema,
	McpToolErrorSchema,
	McpUpdateBaseInputSchema,
	McpUpdateNoteInputSchema,
	McpUploadAttachmentInputSchema,
	TextReadResultSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** Epoch of every synthetic result. */
const EPOCH = "0123456789abcdef0123456789abcdef";

/** One valid guide token shape: prefix, payload part, and a 43-character MAC part. */
const TOKEN = `gt1.${"A".repeat(40)}.${"B".repeat(43)}`;

/** One valid chain with a problem. */
const GUIDE = {
	chain: ["AGENTS.md", "a/AGENTS.md"],
	problems: [{ path: "a/AGENTS.md", reason: "too_large" }],
};

describe("folder guide schemas", () => {
	it("states the design limits", () => {
		expect(FOLDER_GUIDE_LIMITS).toEqual({
			maxChain: 8,
			maxGuideBytes: 65_536,
			maxTokenLength: 766,
			maxTokens: 8,
			maxTokenInputLength: 1_024,
		});
	});

	it("accepts a chain of 8 paths with problems and refuses 9 or extra fields", () => {
		const chain = Array.from({ length: 8 }, (_, index) => `${index}/AGENTS.md`);
		expect(
			FolderGuideSchema.safeParse({
				chain,
				problems: [{ path: "x/AGENTS.md", reason: "chain_too_long" }],
			}).success,
		).toBe(true);
		expect(
			FolderGuideSchema.safeParse({ chain: [...chain, "9/AGENTS.md"] }).success,
		).toBe(false);
		expect(
			FolderGuideSchema.safeParse({ chain, etag: `"${EPOCH}.1"` }).success,
		).toBe(false);
		expect(
			FolderGuideSchema.safeParse({
				chain,
				problems: [{ path: "x.md", reason: "missing" }],
			}).success,
		).toBe(false);
	});

	it("accepts only the token shape within 766 characters", () => {
		expect(GuideTokenSchema.safeParse(TOKEN).success).toBe(true);
		expect(GuideTokenSchema.safeParse(`gt2${TOKEN.slice(3)}`).success).toBe(
			false,
		);
		expect(
			GuideTokenSchema.safeParse(`gt1.${"A".repeat(718)}.${"B".repeat(44)}`)
				.success,
		).toBe(false);
	});

	it("accepts read options with a token flag and an optional ETag", () => {
		expect(GuideReadOptionsSchema.safeParse({ token: true }).success).toBe(
			true,
		);
		expect(
			GuideReadOptionsSchema.safeParse({ token: false, etag: `"${EPOCH}.2"` })
				.success,
		).toBe(true);
		expect(GuideReadOptionsSchema.safeParse({}).success).toBe(false);
	});
});

describe("guide fields on read results", () => {
	it("allows guide and guide_token on read_note and read_notes items", () => {
		const read = {
			epoch: EPOCH,
			path: "a/AGENTS.md",
			etag: `"${EPOCH}.1"`,
			content: "rules",
			truncated: false,
		};
		expect(
			McpReadNoteResultSchema.safeParse({
				...read,
				guide: GUIDE,
				guide_token: TOKEN,
			}).success,
		).toBe(true);
		const { epoch: _epoch, ...item } = read;
		expect(
			McpReadNotesItemResultSchema.safeParse({
				...item,
				index: 0,
				ok: true,
				guide: GUIDE,
				guide_token: TOKEN,
			}).success,
		).toBe(true);
	});

	it("allows guide but not guide_token on read_section and read_base", () => {
		const section = {
			epoch: EPOCH,
			path: "a/note.md",
			etag: `"${EPOCH}.1"`,
			heading: "Title",
			content: "# Title",
			range: { offset: 0, length: 7 },
		};
		expect(
			McpReadSectionResultSchema.safeParse({ ...section, guide: GUIDE })
				.success,
		).toBe(true);
		expect(
			McpReadSectionResultSchema.safeParse({ ...section, guide_token: TOKEN })
				.success,
		).toBe(false);
		const base = {
			epoch: EPOCH,
			path: "a/view.base",
			etag: `"${EPOCH}.1"`,
			content: "views: []",
			truncated: false,
		};
		expect(
			McpReadBaseResultSchema.safeParse({ ...base, guide: GUIDE }).success,
		).toBe(true);
		expect(
			McpReadBaseResultSchema.safeParse({ ...base, guide_token: TOKEN })
				.success,
		).toBe(false);
	});

	it("allows the guide fields on a successful inline read RPC result", () => {
		const body = {
			path: "AGENTS.md",
			etag: `"${EPOCH}.1"`,
			hash: "a".repeat(64),
			size: 1,
			kind: "text",
			deleted: false,
			origin: "client",
			updated_at: 1,
			content: "x",
			offset: 0,
			length: 1,
			truncated: true,
		};
		expect(
			TextReadResultSchema.safeParse({
				ok: true,
				body,
				guide: GUIDE,
				guide_token: TOKEN,
			}).success,
		).toBe(true);
	});
});

describe("guide_config_invalid", () => {
	it("is a file failure with a fixed public code and message", () => {
		expect(
			FileFailureSchema.safeParse({ kind: "guide_config_invalid" }).success,
		).toBe(true);
		expect(encodeFileFailure({ kind: "guide_config_invalid" })).toEqual({
			status: 503,
			body: {
				error: "guide_config_invalid",
				message: "The folder guide configuration is not valid.",
			},
		});
	});
});

/** Write gate refusals: fixed codes, statuses, and messages, with paths only. */
describe("write gate failures", () => {
	/** Eight distinct guide paths. */
	const EIGHT = Array.from({ length: 8 }, (_, index) => `${index}/AGENTS.md`);

	it("encodes guide_required with at most 8 missing paths and status 428", () => {
		expect(
			encodeFileFailure({ kind: "guide_required", missing: EIGHT }),
		).toEqual({
			status: 428,
			body: {
				error: "guide_required",
				message:
					"Read each missing folder guide in full and send its guide token.",
				missing: EIGHT,
			},
		});
		expect(
			FileFailureSchema.safeParse({
				kind: "guide_required",
				missing: [...EIGHT, "8/AGENTS.md"],
			}).success,
		).toBe(false);
		expect(
			FileFailureSchema.safeParse({ kind: "guide_required", missing: [] })
				.success,
		).toBe(false);
	});

	it("encodes guide_protected with status 403 and no details", () => {
		expect(encodeFileFailure({ kind: "guide_protected" })).toEqual({
			status: 403,
			body: {
				error: "guide_protected",
				message: "Only the vault owner can change a folder guide.",
			},
		});
	});

	it("encodes guide_unusable with the guide path, its reason, and status 409", () => {
		for (const reason of ["too_large", "blob", "chain_too_long"] as const)
			expect(
				encodeFileFailure({
					kind: "guide_unusable",
					path: "a/AGENTS.md",
					reason,
				}),
			).toEqual({
				status: 409,
				body: {
					error: "guide_unusable",
					message:
						"A folder guide cannot be used. The vault owner must fix it.",
					path: "a/AGENTS.md",
					reason,
				},
			});
		expect(
			FileFailureSchema.safeParse({
				kind: "guide_unusable",
				path: "a/AGENTS.md",
				reason: "missing",
			}).success,
		).toBe(false);
	});

	it("accepts the gate details only in an MCP tool error", () => {
		const base = { epoch: EPOCH, message: "m" };
		expect(
			McpToolErrorSchema.safeParse({
				...base,
				code: "guide_required",
				missing: EIGHT,
			}).success,
		).toBe(true);
		expect(
			McpToolErrorSchema.safeParse({
				...base,
				code: "guide_unusable",
				path: "a/AGENTS.md",
				reason: "blob",
			}).success,
		).toBe(true);
		expect(
			McpToolErrorSchema.safeParse({
				...base,
				code: "guide_required",
				missing: [...EIGHT, "8/AGENTS.md"],
			}).success,
		).toBe(false);
	});
});

/** The optional `guide_tokens` input of the 12 MCP mutation tools. */
describe("guide_tokens input", () => {
	/** One valid ETag of the epoch. */
	const ETAG = `"${EPOCH}.1"`;
	/** One valid idempotency key. */
	const KEY = "01J00000000000000000000000";
	/** Each mutation input schema with one minimal valid input that has no `guide_tokens`. */
	const TOOLS = [
		[McpCreateNoteInputSchema, { path: "a.md", content: "x", epoch: EPOCH }],
		[McpUpdateNoteInputSchema, { path: "a.md", content: "x", etag: ETAG }],
		[
			McpAppendToNoteInputSchema,
			{ path: "a.md", text: "x", epoch: EPOCH, idempotency_key: KEY },
		],
		[
			AppendUnderHeadingRequestSchema,
			{
				path: "a.md",
				heading: "H",
				text: "x",
				etag: ETAG,
				idempotency_key: KEY,
			},
		],
		[
			McpReplaceInNoteInputSchema,
			{
				path: "a.md",
				etag: ETAG,
				old_string: "a",
				new_string: "b",
				idempotency_key: KEY,
			},
		],
		[
			McpSetTaskInputSchema,
			{ path: "a.md", etag: ETAG, task: "t", done: true, idempotency_key: KEY },
		],
		[McpDeleteNoteInputSchema, { path: "a.md", etag: ETAG }],
		[
			McpRestoreNoteInputSchema,
			{ path: "a.md", source_etag: ETAG, current_etag: ETAG },
		],
		[
			McpCreateBaseInputSchema,
			{ path: "a.base", content: "views: []\n", epoch: EPOCH },
		],
		[
			McpUpdateBaseInputSchema,
			{ path: "a.base", content: "views: []\n", etag: ETAG },
		],
		[McpDeleteBaseInputSchema, { path: "a.base", etag: ETAG }],
		[
			McpUploadAttachmentInputSchema,
			{ path: "a.png", epoch: EPOCH, content_base64: "" },
		],
	] as const;

	it("is optional on every mutation tool and holds at most 8 strings of 1,024 characters", () => {
		for (const [schema, input] of TOOLS) {
			expect(schema.safeParse(input).success).toBe(true);
			expect(
				schema.safeParse({ ...input, guide_tokens: ["x", "y".repeat(1_024)] })
					.success,
			).toBe(true);
			expect(
				schema.safeParse({ ...input, guide_tokens: Array(9).fill("x") })
					.success,
			).toBe(false);
			expect(
				schema.safeParse({ ...input, guide_tokens: ["y".repeat(1_025)] })
					.success,
			).toBe(false);
		}
		expect(GuideTokensInputSchema.safeParse([]).success).toBe(true);
	});
});
