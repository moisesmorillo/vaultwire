/**
 * Identifiers that the adapter creates: UUIDv7 operation keys, random hex IDs and PKCE values.
 * All randomness comes from the runtime, so tests are repeatable.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { MemoryTurnIdSchema } from "@vaultwire/protocol";

/** Lowercase hex text of `bytes`. */
function hex(bytes: Uint8Array): string {
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Base64url text of `bytes`, without padding. */
export function base64Url(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64url");
}

/**
 * Make one canonical lowercase UUIDv7 (RFC 9562). The first 48 bits hold `now` in Unix
 * milliseconds, so the server can find the age of a capture key (spec §6.4).
 *
 * @param now - Unix milliseconds.
 * @param random - Source of 10 random bytes.
 */
export function uuidV7(
	now: number,
	random: (size: number) => Uint8Array,
): string {
	const bytes = new Uint8Array(16);
	bytes.set(random(10), 6);
	const time = BigInt(Math.max(0, Math.floor(now)));
	for (let index = 0; index < 6; index += 1)
		bytes[index] = Number((time >> BigInt(8 * (5 - index))) & 0xffn);
	bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
	bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
	const text = hex(bytes);
	return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

/** Random lowercase hex ID of `bytes` random bytes, used for binding and staging IDs. */
export function randomHexId(
	random: (size: number) => Uint8Array,
	bytes = 16,
): string {
	return hex(random(bytes));
}

/** PKCE verifier (43 base64url characters) and its S256 challenge (RFC 7636). */
export function pkcePair(random: (size: number) => Uint8Array): {
	verifier: string;
	challenge: string;
} {
	const verifier = base64Url(random(32));
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	return { verifier, challenge };
}

/** Hex characters of the SHA-256 prefix in a mapped turn ID: 128 bits. */
const MAPPED_TURN_HEX = 32;

/**
 * Return the wire turn ID of one host turn ID. An ID that `MemoryTurnIdSchema` accepts stays as
 * it is. Any other ID maps to `t` and the first 128 bits of its SHA-256 in hex, so the same
 * host ID always gives the same wire ID. The adapter stores the wire ID when a turn starts, so
 * a capture sends it as both `turn` and `observed_turn`.
 */
export function wireTurnId(hostTurnId: string): string {
	if (MemoryTurnIdSchema.safeParse(hostTurnId).success) return hostTurnId;
	const digest = createHash("sha256").update(hostTurnId, "utf8").digest("hex");
	return `t${digest.slice(0, MAPPED_TURN_HEX)}`;
}
