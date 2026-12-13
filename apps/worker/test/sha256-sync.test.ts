import { sha256Sync } from "@worker/application/sha256";
import { describe, expect, it } from "vitest";

/** Lowercase hex of a byte array. */
function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
}

/** Reference SHA-256 of the platform Web Crypto implementation. */
async function reference(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

/** Deterministic pseudo-random bytes (xorshift32), so a failure is reproducible. */
function pseudoRandomBytes(
	length: number,
	seed: number,
): Uint8Array<ArrayBuffer> {
	let state = seed >>> 0 || 1;
	const bytes = new Uint8Array(length);
	for (let index = 0; index < length; index += 1) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		state >>>= 0;
		bytes[index] = state & 0xff;
	}
	return bytes;
}

describe("sha256Sync", () => {
	it("matches the NIST example vectors", async () => {
		const encoder = new TextEncoder();
		const vectors: [string, string][] = [
			["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
			[
				"abc",
				"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
			],
			[
				"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
				"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
			],
			[
				"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
				"cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
			],
		];
		for (const [message, digest] of vectors) {
			const bytes = encoder.encode(message);
			expect(hex(sha256Sync(bytes))).toBe(digest);
			expect(await reference(bytes)).toBe(digest);
		}
	});

	it("matches Web Crypto at every padding boundary", async () => {
		for (const length of [55, 56, 63, 64, 65, 119, 120, 127, 128, 129]) {
			const bytes = pseudoRandomBytes(length, length + 7);
			expect(hex(sha256Sync(bytes)), `length ${length}`).toBe(
				await reference(bytes),
			);
		}
	});

	it("matches Web Crypto on 200 random inputs of 0 to 300 bytes", async () => {
		let seed = 0x9e3779b9;
		for (let round = 0; round < 200; round += 1) {
			seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
			const bytes = pseudoRandomBytes(seed % 301, seed);
			expect(hex(sha256Sync(bytes)), `round ${round}`).toBe(
				await reference(bytes),
			);
		}
	});

	it("returns a fresh 32-byte digest and does not change its input", () => {
		const input = new Uint8Array([1, 2, 3]);
		const first = sha256Sync(input);
		first.fill(0);
		expect(sha256Sync(input)).toHaveLength(32);
		expect(hex(sha256Sync(input))).not.toBe(hex(first));
		expect(Array.from(input)).toEqual([1, 2, 3]);
	});
});
