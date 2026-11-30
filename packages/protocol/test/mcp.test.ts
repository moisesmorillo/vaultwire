import {
	formatObsidianUri,
	McpHistoryResultSchema,
	McpListBasesResultSchema,
	McpListNotesInputSchema,
	McpListNotesResultSchema,
	McpNoteBridgeUrlSchema,
	McpReadNoteInputSchema,
	McpReadNoteResultSchema,
	McpSearchNotesInputSchema,
	McpSearchNotesResultSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

describe("MCP read schemas", () => {
	it("accepts bounded list and read inputs", () => {
		expect(
			McpListNotesInputSchema.safeParse({ prefix: "Agents/" }).success,
		).toBe(true);
		expect(
			McpReadNoteInputSchema.safeParse({
				path: "Agents/Log/2026-10-24.md",
				offset: 10,
				length: 20,
			}).success,
		).toBe(true);
	});

	it("accepts the HTTPS URL option on note read requests", () => {
		expect(
			McpListNotesInputSchema.safeParse({ include_url: true }).success,
		).toBe(true);
		expect(
			McpReadNoteInputSchema.safeParse({
				path: "Agents/Note.md",
				include_url: true,
			}).success,
		).toBe(true);
		expect(
			McpSearchNotesInputSchema.safeParse({
				query: "agent",
				include_url: true,
			}).success,
		).toBe(true);
		expect(
			McpListNotesInputSchema.safeParse({ include_url: false }).success,
		).toBe(true);
		expect(
			McpListNotesInputSchema.safeParse({ include_url: "yes" }).success,
		).toBe(false);
		expect(
			McpListNotesInputSchema.safeParse({ include_obsidian_uri: false })
				.success,
		).toBe(false);
	});

	it("accepts optional HTTPS URL fields on note result paths", () => {
		const url = "https://vaultwire.mmorillo.dev/open#file=Agents%2FNote.md";
		expect(
			McpListNotesResultSchema.safeParse({
				epoch: "0123456789abcdef0123456789abcdef",
				entries: [
					{
						path: "Agents/Note.md",
						etag: '"0123456789abcdef0123456789abcdef.1"',
						size: 1,
						updated_at: 1,
						large: false,
						url,
					},
				],
			}).success,
		).toBe(true);
		expect(
			McpReadNoteResultSchema.safeParse({
				epoch: "0123456789abcdef0123456789abcdef",
				path: "Agents/Note.md",
				etag: '"0123456789abcdef0123456789abcdef.1"',
				truncated: false,
				url,
			}).success,
		).toBe(true);
		expect(
			McpSearchNotesResultSchema.safeParse({
				epoch: "0123456789abcdef0123456789abcdef",
				results: [
					{
						path: "Agents/Note.md",
						etag: '"0123456789abcdef0123456789abcdef.1"',
						snippet: "agent",
						score: 1,
						url,
					},
				],
				indexed_files: 1,
				unindexed_large_files: 0,
			}).success,
		).toBe(true);
		expect(
			McpReadNoteResultSchema.safeParse({
				epoch: "0123456789abcdef0123456789abcdef",
				path: "Agents/Note.md",
				etag: '"0123456789abcdef0123456789abcdef.1"',
				truncated: false,
				obsidian_uri: "obsidian://open?file=Agents%2FNote.md",
			}).success,
		).toBe(false);
	});

	it("keeps Base result contracts separate from note URL fields", () => {
		const baseResult = {
			epoch: "0123456789abcdef0123456789abcdef",
			entries: [
				{
					path: "Data/Index.base",
					etag: '"0123456789abcdef0123456789abcdef.1"',
					size: 1,
					updated_at: 1,
					large: false,
					url: "https://vaultwire.mmorillo.dev/open#file=Data%2FIndex.base",
				},
			],
		};
		expect(McpListBasesResultSchema.safeParse(baseResult).success).toBe(false);
	});

	it("rejects invalid URL schemes and routes in every note result", () => {
		const validUrl = "https://service.test/open#file=Agents%2FNote.md";
		expect(McpNoteBridgeUrlSchema.safeParse(validUrl).success).toBe(true);
		const invalidUrls = [
			"obsidian://open?file=Agents%2FNote.md",
			"http://service.test/open#file=Agents%2FNote.md",
			"https://service.test/other#file=Agents%2FNote.md",
			"https://service.test/open?file=Agents%2FNote.md",
		];
		for (const url of invalidUrls) {
			expect(McpNoteBridgeUrlSchema.safeParse(url).success).toBe(false);
			expect(
				McpReadNoteResultSchema.safeParse({
					epoch: "0123456789abcdef0123456789abcdef",
					path: "Agents/Note.md",
					etag: '"0123456789abcdef0123456789abcdef.1"',
					truncated: false,
					url,
				}).success,
			).toBe(false);
			expect(
				McpListNotesResultSchema.safeParse({
					epoch: "0123456789abcdef0123456789abcdef",
					entries: [
						{
							path: "Agents/Note.md",
							etag: '"0123456789abcdef0123456789abcdef.1"',
							size: 1,
							updated_at: 1,
							large: false,
							url,
						},
					],
				}).success,
			).toBe(false);
			expect(
				McpSearchNotesResultSchema.safeParse({
					epoch: "0123456789abcdef0123456789abcdef",
					results: [
						{
							path: "Agents/Note.md",
							etag: '"0123456789abcdef0123456789abcdef.1"',
							snippet: "agent",
							score: 1,
							url,
						},
					],
					indexed_files: 1,
					unindexed_large_files: 0,
				}).success,
			).toBe(false);
		}
	});

	it("formats one validated path without targeting ambiguous hash paths", () => {
		expect(formatObsidianUri("Folder/Nested Note.md")).toBe(
			"obsidian://open?file=Folder%2FNested%20Note.md",
		);
		expect(formatObsidianUri("Folder/a+b%20.md")).toBe(
			"obsidian://open?file=Folder%2Fa%2Bb%2520.md",
		);
		expect(formatObsidianUri("Report%2Efinal.md")).toBeUndefined();
		expect(formatObsidianUri("Report%25final.md")).toBe(
			"obsidian://open?file=Report%2525final.md",
		);
		expect(formatObsidianUri("Café.md")).toBe(
			"obsidian://open?file=Caf%C3%A9.md",
		);
		expect(formatObsidianUri("Folder/heading#part.md")).toBeUndefined();
		expect(formatObsidianUri("Folder/\uD800.md")).toBeUndefined();
		expect(formatObsidianUri("Folder/\uDC00.md")).toBeUndefined();
		expect(formatObsidianUri("Folder/💖.md")).toBe(
			"obsidian://open?file=Folder%2F%F0%9F%92%96.md",
		);
		expect(() => formatObsidianUri("../invalid.md")).toThrow();
	});

	it("rejects unknown fields and invalid search bounds", () => {
		expect(
			McpListNotesInputSchema.safeParse({ prefix: "", identity: "forged" })
				.success,
		).toBe(false);
		expect(McpSearchNotesInputSchema.safeParse({ query: "ab" }).success).toBe(
			false,
		);
	});

	it("requires epoch-bearing history results", () => {
		expect(
			McpHistoryResultSchema.safeParse({
				epoch: "0123456789abcdef0123456789abcdef",
				entries: [],
			}).success,
		).toBe(true);
		expect(McpHistoryResultSchema.safeParse({ entries: [] }).success).toBe(
			false,
		);
	});
});
