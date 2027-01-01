/**
 * The identity text of a change row, and the record of the last change row that retention
 * removed. The blob cleanup guard compares the history of the database by these identities.
 * @packageDocumentation
 */
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { type changes, meta } from "@worker/infrastructure/sqlite/schema-model";
import { eq } from "drizzle-orm";

/**
 * The optional `meta` row that holds the sequence and the digest of the last change row that
 * retention removed. It needs no schema version: an absent row and a row that does not decode read as
 * no record.
 */
const PRUNED_CHANGE_KEY = "blob_gc_pruned_change_v1";

/**
 * Give the identity text of a change row: each column as one JSON array, with the sequence
 * first. Two databases give the same text only for the same change.
 */
export function changeIdentityText(row: typeof changes.$inferSelect): string {
	return JSON.stringify([
		row.seq,
		row.op,
		row.path,
		row.rev,
		row.hash,
		row.fromPath,
		row.fromRev,
		row.origin,
		row.at,
	]);
}

/** The 64 round constants of SHA-256. */
const SHA256_ROUNDS = Uint32Array.from(
	[
		"428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5",
		"d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174",
		"e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da",
		"983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967",
		"27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85",
		"a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070",
		"19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3",
		"748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2",
	]
		.join(" ")
		.split(" ")
		.map((word) => Number.parseInt(word, 16)),
);

/**
 * Give the SHA-256 digest of `text` as lowercase hexadecimal text, without a wait. The digest of
 * the platform is asynchronous, and retention needs the digest inside its synchronous
 * transaction. The result equals the digest of the platform for the UTF-8 bytes of `text`.
 */
export function sha256Hex(text: string): string {
	const bytes = new TextEncoder().encode(text);
	const padded = new Uint8Array(((bytes.length + 8) >> 6) * 64 + 64);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
	view.setUint32(padded.length - 4, (bytes.length << 3) >>> 0);
	const state = Uint32Array.from([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
		0x1f83d9ab, 0x5be0cd19,
	]);
	const words = new Uint32Array(64);
	/** Rotate the 32-bit `value` right by `count` bits. */
	const rotate = (value: number, count: number) =>
		(value >>> count) | (value << (32 - count));
	for (let offset = 0; offset < padded.length; offset += 64) {
		for (let index = 0; index < 16; index += 1)
			words[index] = view.getUint32(offset + index * 4);
		for (let index = 16; index < 64; index += 1) {
			const low = words[index - 15] ?? 0;
			const high = words[index - 2] ?? 0;
			words[index] =
				(words[index - 16] ?? 0) +
				(rotate(low, 7) ^ rotate(low, 18) ^ (low >>> 3)) +
				(words[index - 7] ?? 0) +
				(rotate(high, 17) ^ rotate(high, 19) ^ (high >>> 10));
		}
		let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = state;
		for (let index = 0; index < 64; index += 1) {
			const first =
				(h +
					(rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
					((e & f) ^ (~e & g)) +
					(SHA256_ROUNDS[index] ?? 0) +
					(words[index] ?? 0)) |
				0;
			const second =
				((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) +
					((a & b) ^ (a & c) ^ (b & c))) |
				0;
			h = g;
			g = f;
			f = e;
			e = (d + first) | 0;
			d = c;
			c = b;
			b = a;
			a = (first + second) | 0;
		}
		[a, b, c, d, e, f, g, h].forEach((value, index) => {
			state[index] = (state[index] ?? 0) + value;
		});
	}
	return Array.from(state, (word) => word.toString(16).padStart(8, "0")).join(
		"",
	);
}

/**
 * Record `row` as the last change row that retention removed, in the transaction that removes
 * it. So the guard can still compare the history at that sequence. The record holds the
 * sequence and the digest of the row only: no path and no other text of the row stays.
 */
export function recordPrunedChange(
	tx: VaultTransaction,
	row: typeof changes.$inferSelect,
): void {
	const value = JSON.stringify([row.seq, sha256Hex(changeIdentityText(row))]);
	tx.insert(meta)
		.values({ key: PRUNED_CHANGE_KEY, value })
		.onConflictDoUpdate({ target: meta.key, set: { value } })
		.run();
}

/**
 * Give the identity of the change row at `seq` when it is the last one that retention removed.
 * `null` for each other sequence, and when the record is absent or does not decode.
 */
export function prunedChangeIdentity(
	tx: VaultTransaction,
	seq: number,
): string | null {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, PRUNED_CHANGE_KEY))
		.all()[0]?.value;
	if (value === undefined) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed) || parsed[0] !== seq) return null;
		const digest: unknown = parsed[1];
		return typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)
			? digest
			: null;
	} catch {
		return null;
	}
}
