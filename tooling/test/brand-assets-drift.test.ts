import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";

/** Eight-byte signature that starts every PNG file. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Keyword of the `tEXt` chunk in which the ICO generator records the source PNG digest. */
const SOURCE_DIGEST_KEYWORD = "Source SHA-256";

/** One PNG chunk: its four-letter type and its data bytes. */
interface PngChunk {
	type: string;
	data: Buffer;
}

/**
 * Split a PNG into chunks after its signature and fail on a bad signature, a chunk that
 * runs past the end, or a CRC mismatch.
 */
function pngChunks(png: Buffer): PngChunk[] {
	expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
	const chunks: PngChunk[] = [];
	let offset = 8;
	while (offset < png.byteLength) {
		const length = png.readUInt32BE(offset);
		const end = offset + 12 + length;
		expect(end).toBeLessThanOrEqual(png.byteLength);
		const typeAndData = png.subarray(offset + 4, offset + 8 + length);
		expect(png.readUInt32BE(offset + 8 + length)).toBe(crc32(typeAndData));
		chunks.push({
			type: typeAndData.subarray(0, 4).toString("latin1"),
			data: typeAndData.subarray(4),
		});
		offset = end;
	}
	return chunks;
}

/** One ICO directory entry: declared pixel size and the payload it points to. */
interface IcoEntry {
	width: number;
	height: number;
	payload: Buffer;
	offset: number;
}

/**
 * Parse an ICO container: a six-byte ICONDIR (reserved 0, type 1, count), one 16-byte
 * ICONDIRENTRY per frame, then the payloads. A width or height byte of 0 means 256.
 */
function icoEntries(ico: Buffer): IcoEntry[] {
	expect(ico.readUInt16LE(0)).toBe(0);
	expect(ico.readUInt16LE(2)).toBe(1);
	const count = ico.readUInt16LE(4);
	return Array.from({ length: count }, (_, index) => {
		const entry = 6 + index * 16;
		expect(ico.readUInt8(entry + 2)).toBe(0);
		expect(ico.readUInt8(entry + 3)).toBe(0);
		expect(ico.readUInt16LE(entry + 4)).toBe(1);
		expect(ico.readUInt16LE(entry + 6)).toBe(32);
		const length = ico.readUInt32LE(entry + 8);
		const offset = ico.readUInt32LE(entry + 12);
		expect(offset + length).toBeLessThanOrEqual(ico.byteLength);
		return {
			width: ico.readUInt8(entry) || 256,
			height: ico.readUInt8(entry + 1) || 256,
			payload: ico.subarray(offset, offset + length),
			offset,
		};
	});
}

/** Read one repository file as raw bytes, relative to the repository root. */
function repositoryBytes(path: string): Buffer {
	return readFileSync(new URL(`../../${path}`, import.meta.url));
}

/** Remove one trailing line feed so editor newline policy does not count as drift. */
function withoutTrailingNewline(text: string): string {
	return text.replace(/\r?\n$/, "");
}

describe("Worker brand assets", () => {
	it("bundles the same PNG bytes as the documented icon", () => {
		expect(
			repositoryBytes("apps/worker/src/transport/assets/vaultwire-icon.png"),
		).toEqual(repositoryBytes("docs/assets/vaultwire-icon.png"));
	});

	it("serves the same SVG markup as the documented icon", () => {
		const source = repositoryBytes(
			"apps/worker/src/transport/brand-assets.ts",
		).toString("utf8");
		const match = /const ICON_SVG =\s*'([^']*)';/.exec(source);
		expect(match).not.toBeNull();
		expect(withoutTrailingNewline(match?.[1] ?? "")).toBe(
			withoutTrailingNewline(
				repositoryBytes("docs/assets/vaultwire-icon.svg").toString("utf8"),
			),
		);
	});

	it("keeps production Worker source independent of docs/", () => {
		const source = repositoryBytes(
			"apps/worker/src/transport/brand-assets.ts",
		).toString("utf8");
		expect(source).not.toMatch(/from\s+["'][^"']*docs\//);
	});

	it("bundles a 16, 32 and 48 px ICO generated from the documented PNG", () => {
		const ico = repositoryBytes(
			"apps/worker/src/transport/assets/vaultwire-icon.ico",
		);
		const sourceDigest = createHash("sha256")
			.update(repositoryBytes("docs/assets/vaultwire-icon.png"))
			.digest("hex");
		const entries = icoEntries(ico);
		expect(entries.map(({ width, height }) => [width, height])).toEqual([
			[16, 16],
			[32, 32],
			[48, 48],
		]);
		let expectedOffset = 6 + entries.length * 16;
		for (const entry of entries) {
			expect(entry.offset).toBe(expectedOffset);
			expectedOffset += entry.payload.byteLength;
			const chunks = pngChunks(entry.payload);
			const header = chunks[0];
			expect(header?.type).toBe("IHDR");
			expect(header?.data.readUInt32BE(0)).toBe(entry.width);
			expect(header?.data.readUInt32BE(4)).toBe(entry.height);
			// Bit depth 8 and color type 6 (RGBA) match the declared 32 bits per pixel.
			expect(header?.data.readUInt8(8)).toBe(8);
			expect(header?.data.readUInt8(9)).toBe(6);
			expect(chunks.at(-1)?.type).toBe("IEND");
			expect(
				chunks
					.filter(({ type }) => type === "tEXt")
					.map(({ data }) => data.toString("latin1")),
			).toContain(`${SOURCE_DIGEST_KEYWORD}\0${sourceDigest}`);
		}
		expect(expectedOffset).toBe(ico.byteLength);
	});
});
