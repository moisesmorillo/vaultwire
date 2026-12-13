/**
 * Synchronous SHA-256 (FIPS 180-4) in plain TypeScript. The memory projection runs inside one
 * synchronous SQLite transaction, where `crypto.subtle` (asynchronous) cannot run, and the
 * Worker has no `nodejs_compat` hash. Use it only for small inputs, such as memory fingerprints
 * and vector IDs. It is not constant-time, so never use it to compare secrets.
 * @packageDocumentation
 */

/** The 64 SHA-256 round constants: the first 32 bits of the fractional cube roots of the first 64 primes. */
const ROUND_CONSTANTS = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
	0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
	0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
	0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** The SHA-256 initial hash value: the first 32 bits of the fractional square roots of the first 8 primes. */
const INITIAL_HASH = [
	0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
	0x1f83d9ab, 0x5be0cd19,
] as const;

/** Rotate a 32-bit word right by `bits` (1 to 31). */
function rotateRight(word: number, bits: number): number {
	return (word >>> bits) | (word << (32 - bits));
}

/**
 * Return the 32-byte SHA-256 digest of `bytes` as a new array. The input is not changed. The
 * function allocates the padded message, so keep inputs small (the memory callers use at most a
 * few KiB).
 */
export function sha256Sync(bytes: Uint8Array): Uint8Array {
	const bitLength = bytes.byteLength * 8;
	const paddedLength = Math.ceil((bytes.byteLength + 9) / 64) * 64;
	const message = new Uint8Array(paddedLength);
	message.set(bytes);
	message[bytes.byteLength] = 0x80;
	const view = new DataView(message.buffer);
	view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
	view.setUint32(paddedLength - 4, bitLength >>> 0);
	const hash = Uint32Array.from(INITIAL_HASH);
	const schedule = new Uint32Array(64);
	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let index = 0; index < 16; index += 1)
			schedule[index] = view.getUint32(offset + index * 4);
		for (let index = 16; index < 64; index += 1) {
			const early = schedule[index - 15] ?? 0;
			const late = schedule[index - 2] ?? 0;
			const sigma0 =
				rotateRight(early, 7) ^ rotateRight(early, 18) ^ (early >>> 3);
			const sigma1 =
				rotateRight(late, 17) ^ rotateRight(late, 19) ^ (late >>> 10);
			schedule[index] =
				(schedule[index - 16] ?? 0) +
				sigma0 +
				(schedule[index - 7] ?? 0) +
				sigma1;
		}
		let [a, b, c, d, e, f, g, h] = hash;
		for (let index = 0; index < 64; index += 1) {
			const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
			const choice = (e & f) ^ (~e & g);
			const first =
				(h +
					sum1 +
					choice +
					(ROUND_CONSTANTS[index] ?? 0) +
					(schedule[index] ?? 0)) >>>
				0;
			const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
			const majority = (a & b) ^ (a & c) ^ (b & c);
			const second = (sum0 + majority) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + first) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (first + second) >>> 0;
		}
		hash[0] += a;
		hash[1] += b;
		hash[2] += c;
		hash[3] += d;
		hash[4] += e;
		hash[5] += f;
		hash[6] += g;
		hash[7] += h;
	}
	const digest = new Uint8Array(32);
	const output = new DataView(digest.buffer);
	for (let index = 0; index < 8; index += 1)
		output.setUint32(index * 4, hash[index] ?? 0);
	return digest;
}
