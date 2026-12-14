import {
	MAX_BLOB_BYTES,
	McpBeginAttachmentUploadInputSchema,
	McpBeginAttachmentUploadResultSchema,
	McpReadAttachmentInputSchema,
	McpReadAttachmentOutputSchema,
	McpReadAttachmentUrlResultSchema,
	TransferGrantIssueRequestSchema,
	TransferTokenSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** One valid upload grant request. */
const BEGIN = {
	path: "Agents/scan.pdf",
	epoch: "0123456789abcdef0123456789abcdef",
	sha256: "a".repeat(64),
	size: 10,
};

/** One canonical capability token: 43 base64url characters. */
const TOKEN = `${"A".repeat(42)}_`;

describe("attachment transfer schemas", () => {
	it("accepts a strict upload grant request up to the blob limit", () => {
		expect(MAX_BLOB_BYTES).toBe(25_000_000);
		expect(McpBeginAttachmentUploadInputSchema.safeParse(BEGIN).success).toBe(
			true,
		);
		expect(
			McpBeginAttachmentUploadInputSchema.safeParse({
				...BEGIN,
				size: MAX_BLOB_BYTES,
			}).success,
		).toBe(true);
		for (const bad of [
			{ size: 0 },
			{ size: 1.5 },
			{ sha256: "A".repeat(64) },
			{ path: "Agents/a.md" },
			{ extra: 1 },
		])
			expect(
				McpBeginAttachmentUploadInputSchema.safeParse({ ...BEGIN, ...bad })
					.success,
				JSON.stringify(bad),
			).toBe(false);
		const oversize = McpBeginAttachmentUploadInputSchema.safeParse({
			...BEGIN,
			size: MAX_BLOB_BYTES + 1,
		});
		expect(oversize.success).toBe(false);
		expect(
			oversize.error?.issues.some(
				(issue) =>
					issue.code === "custom" && issue.params?.failure === "blob_too_large",
			),
		).toBe(true);
	});

	it("accepts optional guide tokens within the guide token bounds", () => {
		expect(
			McpBeginAttachmentUploadInputSchema.safeParse({
				...BEGIN,
				guide_tokens: ["gt1.a.b", "x".repeat(1_024)],
			}).success,
		).toBe(true);
		for (const guide_tokens of [
			Array.from({ length: 9 }, () => "gt1.a.b"),
			["x".repeat(1_025)],
			"gt1.a.b",
		])
			expect(
				McpBeginAttachmentUploadInputSchema.safeParse({
					...BEGIN,
					guide_tokens,
				}).success,
			).toBe(false);
	});

	it("binds the returned headers and URL to the grant", () => {
		const result = {
			epoch: BEGIN.epoch,
			upload_url: `https://service.test/v1/uploads/${TOKEN}`,
			method: "PUT",
			headers: { "X-Content-SHA256": "a".repeat(64), "X-Content-Size": "10" },
			expires_at: 1_800_000_000_000,
		};
		expect(McpBeginAttachmentUploadResultSchema.safeParse(result).success).toBe(
			true,
		);
		for (const upload_url of [
			`http://service.test/v1/uploads/${TOKEN}`,
			`https://service.test/v1/downloads/${TOKEN}`,
			"https://service.test/v1/uploads/short",
			`https://service.test/v1/uploads/${TOKEN}?x=1`,
		])
			expect(
				McpBeginAttachmentUploadResultSchema.safeParse({
					...result,
					upload_url,
				}).success,
				upload_url,
			).toBe(false);
	});

	it("adds an optional read mode and a URL result without bytes", () => {
		expect(
			McpReadAttachmentInputSchema.safeParse({
				path: "Agents/a.pdf",
				mode: "url",
			}).success,
		).toBe(true);
		expect(
			McpReadAttachmentInputSchema.safeParse({
				path: "Agents/a.pdf",
				mode: "stream",
			}).success,
		).toBe(false);
		const link = {
			epoch: BEGIN.epoch,
			path: "Agents/a.pdf",
			etag: `"${BEGIN.epoch}.3"`,
			size: MAX_BLOB_BYTES,
			content_type: "application/pdf",
			download_url: `https://service.test/v1/downloads/${TOKEN}`,
			expires_at: 1_800_000_000_000,
		};
		expect(McpReadAttachmentUrlResultSchema.safeParse(link).success).toBe(true);
		expect(
			McpReadAttachmentUrlResultSchema.safeParse({
				...link,
				content_base64: "",
			}).success,
		).toBe(false);
		expect(McpReadAttachmentOutputSchema).toMatchObject({ type: "object" });
	});

	it("validates capability tokens and internal grant requests", () => {
		expect(TransferTokenSchema.safeParse(TOKEN).success).toBe(true);
		for (const token of ["A".repeat(42), "A".repeat(44), `${"A".repeat(42)}+`])
			expect(TransferTokenSchema.safeParse(token).success, token).toBe(false);
		expect(
			TransferGrantIssueRequestSchema.safeParse({
				kind: "upload",
				token_hash: "f".repeat(64),
				path: BEGIN.path,
				epoch: BEGIN.epoch,
				hash: BEGIN.sha256,
				size: BEGIN.size,
			}).success,
		).toBe(true);
		expect(
			TransferGrantIssueRequestSchema.safeParse({
				kind: "download",
				token_hash: "f".repeat(64),
				path: BEGIN.path,
				etag: `"${BEGIN.epoch}.3"`,
				hash: BEGIN.sha256,
				size: 0,
			}).success,
		).toBe(true);
		expect(
			TransferGrantIssueRequestSchema.safeParse({
				kind: "upload",
				token_hash: "F".repeat(64),
				path: BEGIN.path,
				epoch: BEGIN.epoch,
				hash: BEGIN.sha256,
				size: BEGIN.size,
			}).success,
		).toBe(false);
	});
});
