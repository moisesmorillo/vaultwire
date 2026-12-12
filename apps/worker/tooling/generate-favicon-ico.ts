/**
 * Generate the Worker's `/favicon.ico` from the documented brand icon.
 *
 * Run from `apps/worker` on macOS: `bun run favicon:generate` (that is,
 * `bun tooling/generate-favicon-ico.ts`). Pass `--check` to regenerate in memory and exit
 * nonzero when the checked-in ICO differs.
 *
 * The macOS `sips` tool resizes `docs/assets/vaultwire-icon.png` to 16, 32 and 48 px PNG
 * frames with `sips -z <n> <n> <source> --out <frame>`. Each frame gets a `tEXt` chunk
 * `Source SHA-256` with the digest of the source file. A drift test on any platform reads
 * that digest to prove that the ICO comes from the current source. The script packs the
 * frames into one ICO container: ICONDIR, one ICONDIRENTRY per frame, then the PNG data.
 * It writes `src/transport/assets/vaultwire-icon.ico` and needs no package dependency.
 *
 * Repeated `sips` runs on the generating macOS version gave the same bytes. Another macOS
 * version can resample differently, so `--check` can fail there with an unchanged source.
 * The cross-platform drift test checks the structure and the source digest, not bytes.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";

/** Source brand icon, a 512x512 PNG, resolved from this file so any working directory works. */
const SOURCE_PNG = fileURLToPath(
	new URL("../../../docs/assets/vaultwire-icon.png", import.meta.url),
);

/** Checked-in ICO that the Worker bundles with the Wrangler `Data` rule for ICO files. */
const OUTPUT_ICO = fileURLToPath(
	new URL("../src/transport/assets/vaultwire-icon.ico", import.meta.url),
);

/** Frame edge lengths in pixels, in ICONDIRENTRY order. */
const FRAME_SIZES = [16, 32, 48] as const;

/** Keyword of the `tEXt` chunk that records the source PNG SHA-256 in each frame. */
const SOURCE_DIGEST_KEYWORD = "Source SHA-256";

/** Byte length of the ICONDIR header and of each ICONDIRENTRY. */
const ICONDIR_BYTES = 6;
/** Byte length of one ICONDIRENTRY. */
const ICONDIRENTRY_BYTES = 16;

/** One PNG frame ready to pack: its square edge length and its complete PNG bytes. */
interface IcoFrame {
	/** Edge length in pixels, 1 to 256. */
	size: number;
	/** Complete PNG file bytes. */
	png: Buffer;
}

/**
 * Resize the source PNG to one square frame with `sips` in a scratch directory.
 *
 * @throws If `sips` is missing (not macOS) or exits with a nonzero status.
 */
function resizeWithSips(
	source: string,
	size: number,
	directory: string,
): Buffer {
	const out = join(directory, `${size}.png`);
	execFileSync(
		"sips",
		["-z", String(size), String(size), source, "--out", out],
		{
			stdio: "pipe",
		},
	);
	return readFileSync(out);
}

/** Build one PNG chunk: big-endian length, type, data, and CRC-32 over type and data. */
function pngChunk(type: string, data: Buffer): Buffer {
	const typeAndData = Buffer.concat([Buffer.from(type, "latin1"), data]);
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.byteLength);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(typeAndData));
	return Buffer.concat([length, typeAndData, crc]);
}

/**
 * Insert a `tEXt` chunk with the source digest just before `IEND`.
 *
 * @throws If the PNG does not end with a standard 12-byte `IEND` chunk.
 */
function withSourceDigest(png: Buffer, digest: string): Buffer {
	const iendStart = png.byteLength - 12;
	if (png.subarray(iendStart + 4, iendStart + 8).toString("latin1") !== "IEND")
		throw new Error("Resized frame does not end with IEND");
	const text = pngChunk(
		"tEXt",
		Buffer.from(`${SOURCE_DIGEST_KEYWORD}\0${digest}`, "latin1"),
	);
	return Buffer.concat([
		png.subarray(0, iendStart),
		text,
		png.subarray(iendStart),
	]);
}

/**
 * Pack PNG frames into one ICO container.
 *
 * The ICONDIR holds three little-endian 16-bit values: 0, type 1 (icon), and the frame
 * count. Each ICONDIRENTRY stores width and height (0 means 256), no palette, 1 plane,
 * 32 bits per pixel, the payload length, and its offset. Payloads follow in entry order.
 *
 * @throws If there are no frames, more than 65,535, or a frame edge outside 1 to 256.
 */
function packIco(frames: readonly IcoFrame[]): Buffer {
	if (frames.length === 0 || frames.length > 0xffff)
		throw new Error("An ICO needs 1 to 65,535 frames");
	const header = Buffer.alloc(
		ICONDIR_BYTES + frames.length * ICONDIRENTRY_BYTES,
	);
	header.writeUInt16LE(0, 0);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(frames.length, 4);
	let offset = header.byteLength;
	for (const [index, frame] of frames.entries()) {
		if (!Number.isInteger(frame.size) || frame.size < 1 || frame.size > 256)
			throw new Error(`Invalid ICO frame size: ${frame.size}`);
		const entry = ICONDIR_BYTES + index * ICONDIRENTRY_BYTES;
		header.writeUInt8(frame.size % 256, entry);
		header.writeUInt8(frame.size % 256, entry + 1);
		header.writeUInt8(0, entry + 2);
		header.writeUInt8(0, entry + 3);
		header.writeUInt16LE(1, entry + 4);
		header.writeUInt16LE(32, entry + 6);
		header.writeUInt32LE(frame.png.byteLength, entry + 8);
		header.writeUInt32LE(offset, entry + 12);
		offset += frame.png.byteLength;
	}
	return Buffer.concat([header, ...frames.map(({ png }) => png)]);
}

/**
 * Build the ICO bytes from the source PNG.
 *
 * @throws If `sips` fails or a resized frame does not end with `IEND`.
 */
function generateIco(): Buffer {
	const source = readFileSync(SOURCE_PNG);
	const digest = createHash("sha256").update(source).digest("hex");
	const directory = mkdtempSync(join(tmpdir(), "vaultwire-favicon-"));
	try {
		return packIco(
			FRAME_SIZES.map((size) => ({
				size,
				png: withSourceDigest(
					resizeWithSips(SOURCE_PNG, size, directory),
					digest,
				),
			})),
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const ico = generateIco();
	if (process.argv.includes("--check")) {
		if (!ico.equals(readFileSync(OUTPUT_ICO))) {
			console.error(
				"vaultwire-icon.ico differs from a fresh generation; run bun run favicon:generate",
			);
			process.exit(1);
		}
	} else {
		writeFileSync(OUTPUT_ICO, ico);
		console.log(`Wrote ${OUTPUT_ICO} (${ico.byteLength} bytes)`);
	}
}
