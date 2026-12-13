import {
	CurrentEpochOperationSchema,
	EditChangeRegionSchema,
	EditChangeSchema,
	EditChangesSchema,
	EMPTY_PAYLOAD_HASH,
	encodeFileFailure,
	FileCommandSchema,
	FileFailureSchema,
	MAX_EDIT_CHANGE_REGION_CODE_POINTS,
	MAX_EDIT_CHANGE_REGIONS,
	MAX_EDIT_CHANGE_REGIONS_PER_EDIT,
	MAX_EDIT_CHANGES_BYTES,
	MAX_NOTE_REPLACEMENTS,
	McpListNotesInputSchema,
	McpMutationOutputSchema,
	McpPartialEditOutputSchema,
	McpReadSectionInputSchema,
	McpReadSectionResultSchema,
	McpReplaceInNoteInputSchema,
	McpSearchNotesInputSchema,
	McpSetTaskInputSchema,
	McpToolErrorSchema,
	NoteEditSchema,
	OperationDescriptorSchema,
	OperationIntentSchema,
	SearchHitSchema,
	SearchRequestSchema,
	SearchResultSchema,
	TaskDateSchema,
	TextMutationResultSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** Synthetic epoch shared by the descriptor fixtures. */
const EPOCH = "0123456789abcdef0123456789abcdef";
/** Exact observed revision of the synthetic note. */
const ETAG = `"${EPOCH}.4"`;

describe("partial note edit contracts", () => {
	it("accepts an edit descriptor only with an exact ETag and explicit epoch", () => {
		const descriptor = {
			op: "edit",
			epoch: EPOCH,
			paths: ["Agents/Tasks.md"],
			precondition: { kind: "match", etag: ETAG },
		};
		expect(OperationDescriptorSchema.safeParse(descriptor).success).toBe(true);
		expect(
			OperationDescriptorSchema.safeParse({
				...descriptor,
				precondition: { kind: "none" },
			}).success,
		).toBe(false);
		expect(
			OperationDescriptorSchema.safeParse({ ...descriptor, epoch: undefined })
				.success,
		).toBe(false);
		expect(CurrentEpochOperationSchema.safeParse("edit").success).toBe(true);
	});

	it("bounds the edit identity size as a text_too_large admission failure", () => {
		const intent = {
			op: "edit",
			epoch: EPOCH,
			paths: ["Agents/Tasks.md"],
			precondition: { kind: "match", etag: ETAG },
			payload_hash: EMPTY_PAYLOAD_HASH,
			size: 1_000_001,
		};
		const parsed = OperationIntentSchema.safeParse(intent);
		expect(parsed.success).toBe(false);
		expect(
			parsed.error?.issues.some(
				(issue) =>
					issue.code === "custom" &&
					issue.params?.admissionFailure === "text_too_large",
			),
		).toBe(true);
		expect(
			OperationIntentSchema.safeParse({ ...intent, size: 1_000_000 }).success,
		).toBe(true);
	});

	it("validates replace and set_task edits", () => {
		expect(
			NoteEditSchema.safeParse({
				kind: "replace",
				replacements: [{ old_string: "- [ ] a", new_string: "- [x] a" }],
			}).success,
		).toBe(true);
		expect(
			NoteEditSchema.safeParse({ kind: "replace", replacements: [] }).success,
		).toBe(false);
		expect(
			NoteEditSchema.safeParse({
				kind: "replace",
				replacements: Array.from({ length: 51 }, (_, index) => ({
					old_string: `a${index}`,
					new_string: "b",
				})),
			}).success,
		).toBe(false);
		expect(
			NoteEditSchema.safeParse({
				kind: "replace",
				replacements: [{ old_string: "", new_string: "x" }],
			}).success,
		).toBe(false);
		expect(
			NoteEditSchema.safeParse({
				kind: "replace",
				replacements: [{ old_string: "same", new_string: "same" }],
			}).success,
		).toBe(false);
		expect(
			NoteEditSchema.safeParse({
				kind: "set_task",
				selector: { block_id: "task-1" },
				done: true,
				date: "2026-12-12",
			}).success,
		).toBe(true);
		expect(
			NoteEditSchema.safeParse({
				kind: "set_task",
				selector: { text: "Ship", block_id: "task-1" },
				done: true,
			}).success,
		).toBe(false);
	});

	it("accepts only real calendar dates for task completion", () => {
		expect(TaskDateSchema.safeParse("2028-02-29").success).toBe(true);
		expect(TaskDateSchema.safeParse("2026-02-29").success).toBe(false);
		expect(TaskDateSchema.safeParse("2026-13-01").success).toBe(false);
		expect(TaskDateSchema.safeParse("2026-1-01").success).toBe(false);
	});

	it("requires the key and an exact-ETag single-path edit command", () => {
		const command = {
			op: "edit",
			intent: {
				op: "edit",
				epoch: EPOCH,
				paths: ["Agents/Tasks.md"],
				precondition: { kind: "match", etag: ETAG },
				payload_hash: EMPTY_PAYLOAD_HASH,
				size: 0,
			},
			edit: {
				kind: "set_task",
				selector: { text: "Ship" },
				done: true,
			},
			key: "edit-key-0001",
		};
		expect(FileCommandSchema.safeParse(command).success).toBe(true);
		expect(
			FileCommandSchema.safeParse({ ...command, key: undefined }).success,
		).toBe(false);
	});

	it("accepts exactly one replace_in_note input form", () => {
		const base = {
			path: "Agents/Tasks.md",
			etag: ETAG,
			idempotency_key: "edit-key-0001",
		};
		expect(
			McpReplaceInNoteInputSchema.safeParse({
				...base,
				old_string: "- [ ] a",
				new_string: "- [x] a",
			}).success,
		).toBe(true);
		expect(
			McpReplaceInNoteInputSchema.safeParse({
				...base,
				edits: [{ old_string: "a", new_string: "b", replace_all: true }],
			}).success,
		).toBe(true);
		expect(
			McpReplaceInNoteInputSchema.safeParse({
				...base,
				old_string: "a",
				new_string: "b",
				edits: [{ old_string: "a", new_string: "b" }],
			}).success,
		).toBe(false);
		expect(McpReplaceInNoteInputSchema.safeParse(base).success).toBe(false);
		expect(
			McpReplaceInNoteInputSchema.safeParse({ ...base, old_string: "a" })
				.success,
		).toBe(false);
		expect(
			McpReplaceInNoteInputSchema.safeParse({
				...base,
				old_string: "a",
				new_string: "a",
			}).success,
		).toBe(false);
		expect(
			McpReplaceInNoteInputSchema.safeParse({
				...base,
				idempotency_key: undefined,
				old_string: "a",
				new_string: "b",
			}).success,
		).toBe(false);
	});

	it("accepts exactly one set_task selector and a valid date", () => {
		const base = {
			path: "Agents/Tasks.md",
			etag: ETAG,
			done: true,
			idempotency_key: "task-key-0001",
		};
		expect(
			McpSetTaskInputSchema.safeParse({ ...base, task: "Ship it" }).success,
		).toBe(true);
		expect(
			McpSetTaskInputSchema.safeParse({
				...base,
				block_id: "ship-1",
				date: "2026-12-12",
			}).success,
		).toBe(true);
		expect(
			McpSetTaskInputSchema.safeParse({
				...base,
				task: "Ship it",
				block_id: "ship-1",
			}).success,
		).toBe(false);
		expect(McpSetTaskInputSchema.safeParse(base).success).toBe(false);
		expect(
			McpSetTaskInputSchema.safeParse({
				...base,
				task: "Ship it",
				date: "12/12/2026",
			}).success,
		).toBe(false);
		expect(
			McpSetTaskInputSchema.safeParse({ ...base, block_id: "^ship-1" }).success,
		).toBe(false);
	});

	it("validates read_section requests and UTF-16 range results", () => {
		expect(
			McpReadSectionInputSchema.safeParse({
				path: "Agents/Tasks.md",
				heading: "Today",
				include_subheadings: false,
			}).success,
		).toBe(true);
		expect(
			McpReadSectionInputSchema.safeParse({
				path: "Agents/Tasks.md",
				heading: " ",
			}).success,
		).toBe(false);
		expect(
			McpReadSectionResultSchema.safeParse({
				epoch: EPOCH,
				path: "Agents/Tasks.md",
				etag: ETAG,
				heading: "Today",
				content: "## Today\n- [ ] a\n",
				range: { offset: 10, length: 17 },
			}).success,
		).toBe(true);
		expect(
			McpReadSectionResultSchema.safeParse({
				epoch: EPOCH,
				path: "Agents/Tasks.md",
				etag: ETAG,
				heading: "Today",
				content: "## Today\n",
				range: { offset: 0, length: 3 },
			}).success,
		).toBe(false);
	});

	it("encodes edit failures with their details and canonical statuses", () => {
		expect(
			encodeFileFailure({ kind: "match_not_found", edit_index: 1 }),
		).toEqual({
			status: 404,
			body: {
				error: "match_not_found",
				message: expect.any(String),
				edit_index: 1,
			},
		});
		expect(
			encodeFileFailure({
				kind: "match_not_unique",
				edit_index: 0,
				match_count: 3,
			}),
		).toMatchObject({
			status: 409,
			body: { edit_index: 0, match_count: 3 },
		});
		expect(
			encodeFileFailure({ kind: "task_not_unique", match_count: 2 }),
		).toMatchObject({ status: 409, body: { match_count: 2 } });
		expect(encodeFileFailure({ kind: "task_not_found" }).status).toBe(404);
		expect(encodeFileFailure({ kind: "task_unchanged" }).status).toBe(409);
		expect(
			encodeFileFailure({ kind: "heading_not_unique", match_count: 2 }),
		).toMatchObject({ status: 409, body: { match_count: 2 } });
		expect(
			FileFailureSchema.safeParse({ kind: "match_not_unique", edit_index: 0 })
				.success,
		).toBe(false);
		expect(
			McpToolErrorSchema.safeParse({
				epoch: EPOCH,
				code: "match_not_unique",
				message: "x",
				edit_index: 0,
				match_count: 2,
			}).success,
		).toBe(true);
	});
});

describe("search and list filter contracts", () => {
	it("accepts optional search filters and keeps default requests unchanged", () => {
		expect(
			SearchRequestSchema.parse({ query: "abc", limit: 20 }),
		).toStrictEqual({ query: "abc", limit: 20 });
		expect(
			SearchRequestSchema.safeParse({
				query: "103",
				limit: 5,
				prefix: ["Projects/"],
				whole_word: true,
				scope: "body",
				include_heading: true,
			}).success,
		).toBe(true);
		expect(
			SearchRequestSchema.safeParse({
				query: "103",
				limit: 5,
				scope: "title",
			}).success,
		).toBe(false);
		expect(
			McpSearchNotesInputSchema.safeParse({
				query: "103",
				prefix: "Projects/",
			}).success,
		).toBe(true);
		expect(
			McpSearchNotesInputSchema.safeParse({
				query: "103",
				prefix: Array.from({ length: 17 }, (_, index) => `P${index}/`),
			}).success,
		).toBe(false);
		expect(
			McpSearchNotesInputSchema.safeParse({ query: "103", prefix: [] }).success,
		).toBe(false);
	});

	it("accepts optional hit headings and the scan limit marker", () => {
		expect(
			SearchHitSchema.safeParse({
				path: "A.md",
				etag: ETAG,
				snippet: "x",
				score: -1,
				heading: null,
			}).success,
		).toBe(true);
		expect(
			SearchResultSchema.safeParse({
				epoch: EPOCH,
				results: [],
				indexed_files: 0,
				unindexed_large_files: 0,
				scan_limited: true,
			}).success,
		).toBe(true);
	});

	it("bounds list_notes globs by length and wildcard count", () => {
		expect(
			McpListNotesInputSchema.safeParse({ glob: "Projects/**/*.md" }).success,
		).toBe(true);
		expect(
			McpListNotesInputSchema.safeParse({ glob: "a".repeat(257) }).success,
		).toBe(false);
		expect(
			McpListNotesInputSchema.safeParse({ glob: "*/".repeat(17) }).success,
		).toBe(false);
		expect(
			McpListNotesInputSchema.safeParse({ glob: "?/".repeat(16) }).success,
		).toBe(true);
		expect(McpListNotesInputSchema.safeParse({ glob: "" }).success).toBe(false);
	});
});

/** Build one synthetic change region whose text is `text` with optional context. */
function region(offset: number, text: string, before = "", after = "") {
	return { offset, length: text.length, text, before, after };
}

/** Build one synthetic change entry for `edit_index` with the given regions. */
function entry(editIndex: number, regions: ReturnType<typeof region>[]) {
	return {
		edit_index: editIndex,
		match_count: Math.max(1, regions.length),
		regions,
	};
}

describe("bounded edit change evidence contracts", () => {
	it("publishes the region, operation, size, and entry limits", () => {
		expect(MAX_EDIT_CHANGE_REGIONS_PER_EDIT).toBe(16);
		expect(MAX_EDIT_CHANGE_REGIONS).toBe(64);
		expect(MAX_EDIT_CHANGE_REGION_CODE_POINTS).toBe(512);
		expect(MAX_EDIT_CHANGES_BYTES).toBe(16_384);
	});

	it("accepts bounded changes with truncated, superseded, and zero-length regions", () => {
		const changes = [
			{ ...entry(0, [region(3, "new", "ab ", " cd")]), truncated: true },
			{ edit_index: 1, match_count: 4, regions: [], superseded: true },
			entry(2, [region(9, "", "before", "after")]),
		];
		expect(EditChangesSchema.safeParse(changes).success).toBe(true);
	});

	it("refuses 17 regions in one entry and 65 regions in one operation", () => {
		const seventeen = Array.from({ length: 17 }, (_, index) =>
			region(index, "x"),
		);
		expect(EditChangesSchema.safeParse([entry(0, seventeen)]).success).toBe(
			false,
		);
		const sixteen = Array.from({ length: 16 }, (_, index) =>
			region(index, "x"),
		);
		const sixtyFive = [
			...Array.from({ length: 4 }, (_, index) => entry(index, sixteen)),
			entry(4, [region(0, "x")]),
		];
		expect(EditChangesSchema.safeParse(sixtyFive).success).toBe(false);
		expect(EditChangesSchema.safeParse(sixtyFive.slice(0, 4)).success).toBe(
			true,
		);
	});

	it("refuses a region above 512 code points and counts an astral character once", () => {
		const astral = "😀".repeat(512);
		expect(astral.length).toBe(1_024);
		expect(EditChangeRegionSchema.safeParse(region(0, astral)).success).toBe(
			true,
		);
		expect(
			EditChangeRegionSchema.safeParse(region(0, astral.slice(2), "", "ab"))
				.success,
		).toBe(false);
		expect(
			EditChangeRegionSchema.safeParse({
				offset: 0,
				length: 0,
				text: "x",
				before: "",
				after: "",
			}).success,
		).toBe(false);
	});

	it("refuses changes above 16 KiB of serialized UTF-8 JSON", () => {
		const control = "\u0001".repeat(170);
		const heavy = Array.from({ length: 16 }, (_, index) =>
			region(index * 200, control),
		);
		const changes = [entry(0, heavy), entry(1, heavy.slice(0, 2))];
		expect(
			new TextEncoder().encode(JSON.stringify(changes)).byteLength,
		).toBeGreaterThan(MAX_EDIT_CHANGES_BYTES);
		expect(EditChangesSchema.safeParse(changes).success).toBe(false);
	});

	it("refuses a superseded entry with regions and more entries than replacements", () => {
		expect(
			EditChangeSchema.safeParse({
				...entry(0, [region(0, "x")]),
				superseded: true,
			}).success,
		).toBe(false);
		const many = Array.from({ length: MAX_NOTE_REPLACEMENTS + 1 }, (_, index) =>
			entry(index, []),
		);
		expect(EditChangesSchema.safeParse(many).success).toBe(false);
		expect(
			EditChangesSchema.safeParse(many.slice(0, MAX_NOTE_REPLACEMENTS)).success,
		).toBe(true);
	});

	it("adds optional replayed and changes only to the partial-edit output and the RPC result", () => {
		const receipt = { epoch: EPOCH, etag: ETAG };
		const changes = [entry(0, [region(0, "x")])];
		expect(
			McpPartialEditOutputSchema.safeParse({ ...receipt, changes }).success,
		).toBe(true);
		expect(
			McpPartialEditOutputSchema.safeParse({ ...receipt, replayed: true })
				.success,
		).toBe(true);
		expect(
			McpPartialEditOutputSchema.safeParse({ ...receipt, extra: 1 }).success,
		).toBe(false);
		expect(
			McpMutationOutputSchema.safeParse({ ...receipt, changes }).success,
		).toBe(false);
		const response = {
			status: 200,
			body: {
				path: "Agents/Tasks.md",
				etag: ETAG,
				seq: 4,
				hash: "a".repeat(64),
				size: 1,
				deleted: false,
			},
		};
		expect(
			TextMutationResultSchema.safeParse({ ok: true, response, changes })
				.success,
		).toBe(true);
		expect(
			TextMutationResultSchema.safeParse({ ok: true, response, replayed: true })
				.success,
		).toBe(true);
		expect(
			TextMutationResultSchema.safeParse({
				ok: true,
				response,
				replayed: false,
			}).success,
		).toBe(false);
	});
});
