import {
	encodeFileFailure,
	FileFailureSchema,
	FOLDER_GUIDE_LIMITS,
	FolderGuideSchema,
	GuideReadOptionsSchema,
	GuideTokenSchema,
	McpReadBaseResultSchema,
	McpReadNoteResultSchema,
	McpReadNotesItemResultSchema,
	McpReadSectionResultSchema,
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
