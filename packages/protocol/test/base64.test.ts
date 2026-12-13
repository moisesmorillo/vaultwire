import {
	decodeStrictBase64,
	encodeBase64,
	McpAttachmentBase64Schema,
	McpUploadAttachmentInputSchema,
	strictBase64DecodedLength,
} from "@protocol/index";
import { describe, expect, it } from "vitest";

describe("strict base64", () => {
	it("round-trips every padding form and the empty text", () => {
		for (const size of [0, 1, 2, 3, 4, 70_000]) {
			const bytes = Uint8Array.from(
				{ length: size },
				(_, index) => index % 256,
			);
			const text = encodeBase64(bytes);
			expect(strictBase64DecodedLength(text)).toBe(size);
			expect(decodeStrictBase64(text)).toEqual(bytes);
		}
	});

	it("refuses lenient forms that atob accepts", () => {
		for (const text of [
			"QQ",
			"QR==",
			"QUJ=",
			"QQ= =",
			" QUJD",
			"QUJD\n",
			"QU-_",
			"Q===",
			"=QUJ",
		])
			expect(strictBase64DecodedLength(text), text).toBeUndefined();
		expect(() => decodeStrictBase64("QR==")).toThrow(RangeError);
	});

	it("marks oversize attachment text as blob_too_large without decoding it", () => {
		const oversize = McpAttachmentBase64Schema.safeParse("*".repeat(1_333_337));
		expect(oversize.success).toBe(false);
		expect(oversize.error?.issues).toEqual([
			expect.objectContaining({ code: "too_big", maximum: 1_333_336 }),
			expect.objectContaining({ params: { failure: "blob_too_large" } }),
		]);
		const overByOne = McpAttachmentBase64Schema.safeParse(
			encodeBase64(new Uint8Array(1_000_001)),
		);
		expect(overByOne.error?.issues).toEqual([
			expect.objectContaining({ params: { failure: "blob_too_large" } }),
		]);
		expect(
			McpAttachmentBase64Schema.safeParse(
				encodeBase64(new Uint8Array(1_000_000)),
			).success,
		).toBe(true);
	});

	it("accepts only attachment paths in the upload input", () => {
		const input = {
			epoch: "0123456789abcdef0123456789abcdef",
			content_base64: "AAAA",
		};
		for (const path of ["Agents/a.pdf", "Agents/a.md.backup", "Agents/scan"])
			expect(
				McpUploadAttachmentInputSchema.safeParse({ ...input, path }).success,
				path,
			).toBe(true);
		for (const path of ["Agents/a.md", "Agents/a.CANVAS", "Agents/a.base"])
			expect(
				McpUploadAttachmentInputSchema.safeParse({ ...input, path }).success,
				path,
			).toBe(false);
	});
});
