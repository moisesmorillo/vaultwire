import {
	EpochSchema,
	FOLDER_GUIDE_LIMITS,
	PathSchema,
	type TextReadResult,
} from "@vaultwire/protocol";
import {
	type GuideDelivery,
	type GuideDeliveryRecord,
	guideRecordKey,
} from "@worker/application/folder-guides";

/** Token text prefix of format version 1. */
const GUIDE_TOKEN_PREFIX = "gt1.";

/** MAC domain string. A zero byte separates it from the payload. */
const GUIDE_TOKEN_DOMAIN = new TextEncoder().encode("vaultwire-guide-token-v1");

/** Longest accepted token in characters. Longer text is refused before any decoding. */
export const GUIDE_TOKEN_MAX_LENGTH = FOLDER_GUIDE_LIMITS.maxTokenLength;

/** Key and MAC length in bytes (HMAC-SHA256). */
const GUIDE_TOKEN_KEY_BYTES = 32;

/** Payload header: 16 epoch bytes, 8 revision bytes, 2 path-length bytes. */
const PAYLOAD_HEADER_BYTES = 26;

/** Longest canonical path in UTF-8 bytes, the protocol path bound. */
const MAX_PATH_BYTES = 512;

/** Unpadded base64url text: the alphabet only, no `=`, no whitespace. */
const BASE64URL_TEXT = /^[A-Za-z0-9_-]*$/;

/** Strict UTF-8 decoder: a malformed path payload throws instead of being replaced. */
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Encode bytes as unpadded base64url. */
function encodeBase64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/**
 * Decode canonical unpadded base64url, or `undefined`. The text must use only the URL alphabet,
 * have no padding, have a possible length, and encode its unused trailing bits as zero. So each
 * byte string has exactly one accepted text.
 */
function decodeBase64url(text: string): Uint8Array<ArrayBuffer> | undefined {
	if (!BASE64URL_TEXT.test(text) || text.length % 4 === 1) return undefined;
	const standard = text.replaceAll("-", "+").replaceAll("_", "/");
	let binary: string;
	try {
		binary = atob(standard + "=".repeat((4 - (standard.length % 4)) % 4));
	} catch {
		return undefined;
	}
	const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
	return encodeBase64url(bytes) === text ? bytes : undefined;
}

/** Encode a guide token key as 43 characters of unpadded base64url text, the `meta` value. */
export function encodeGuideTokenKey(bytes: Uint8Array): string {
	return encodeBase64url(bytes);
}

/**
 * Decode a stored key text to exactly 32 bytes, or `undefined` for any other value: padding,
 * another alphabet, nonzero unused bits, or another length. A caller fails closed on `undefined`.
 */
export function decodeGuideTokenKey(
	text: string,
): Uint8Array<ArrayBuffer> | undefined {
	const bytes = decodeBase64url(text);
	return bytes?.length === GUIDE_TOKEN_KEY_BYTES ? bytes : undefined;
}

/** Import 32 key bytes as a non-extractable HMAC-SHA256 key for signing and verification. */
export function importGuideTokenKey(
	bytes: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		bytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

/** Build the MAC input: domain, 0x00, payload, u16be grant length, grant UTF-8. */
function macInput(
	payload: Uint8Array,
	grantId: string,
): Uint8Array<ArrayBuffer> {
	const grant = new TextEncoder().encode(grantId);
	if (grant.length > 0xffff) throw new RangeError("Grant ID is too long");
	const input = new Uint8Array(
		GUIDE_TOKEN_DOMAIN.length + 1 + payload.length + 2 + grant.length,
	);
	let offset = 0;
	input.set(GUIDE_TOKEN_DOMAIN, offset);
	offset += GUIDE_TOKEN_DOMAIN.length + 1;
	input.set(payload, offset);
	offset += payload.length;
	new DataView(input.buffer).setUint16(offset, grant.length);
	input.set(grant, offset + 2);
	return input;
}

/**
 * Build the binary payload of one record. Throws a `RangeError` for an epoch that is not 32
 * lowercase hex characters, a revision that is not a positive safe integer, or a path that is
 * not canonical or longer than 512 UTF-8 bytes.
 */
function encodePayload(record: GuideDeliveryRecord): Uint8Array {
	if (!EpochSchema.safeParse(record.epoch).success)
		throw new RangeError("Guide token epoch is not valid");
	if (!Number.isSafeInteger(record.rev) || record.rev < 1)
		throw new RangeError("Guide token revision is not valid");
	const path = PathSchema.safeParse(record.path);
	if (!path.success || path.data !== record.path)
		throw new RangeError("Guide token path is not canonical");
	const pathBytes = new TextEncoder().encode(record.path);
	if (pathBytes.length > MAX_PATH_BYTES)
		throw new RangeError("Guide token path is too long");
	const payload = new Uint8Array(PAYLOAD_HEADER_BYTES + pathBytes.length);
	for (let index = 0; index < 16; index += 1)
		payload[index] = Number.parseInt(
			record.epoch.slice(index * 2, index * 2 + 2),
			16,
		);
	const view = new DataView(payload.buffer);
	view.setBigUint64(16, BigInt(record.rev));
	view.setUint16(24, pathBytes.length);
	payload.set(pathBytes, PAYLOAD_HEADER_BYTES);
	return payload;
}

/**
 * Decode a payload to its record, or `undefined` when the length field does not match the bytes
 * that follow it, the revision is not a positive safe integer, or the path is not valid canonical
 * UTF-8 within the protocol path rules.
 */
function decodePayload(payload: Uint8Array): GuideDeliveryRecord | undefined {
	if (payload.length < PAYLOAD_HEADER_BYTES) return undefined;
	const view = new DataView(
		payload.buffer,
		payload.byteOffset,
		payload.byteLength,
	);
	const pathLength = view.getUint16(24);
	if (
		pathLength > MAX_PATH_BYTES ||
		payload.length !== PAYLOAD_HEADER_BYTES + pathLength
	)
		return undefined;
	const rev = view.getBigUint64(16);
	if (rev < 1n || rev > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
	let path: string;
	try {
		path = UTF8.decode(payload.subarray(PAYLOAD_HEADER_BYTES));
	} catch {
		return undefined;
	}
	const parsed = PathSchema.safeParse(path);
	if (!parsed.success || parsed.data !== path) return undefined;
	const epoch = Array.from(payload.subarray(0, 16), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	if (!EpochSchema.safeParse(epoch).success) return undefined;
	return { epoch, path, rev: Number(rev) };
}

/**
 * Sign one delivery record for one grant: `gt1.<payload>.<mac>`, both parts unpadded base64url.
 * The MAC is HMAC-SHA256 over the domain string, a zero byte, the payload, and the
 * length-prefixed UTF-8 grant ID. Throws a `RangeError` for a record outside the token bounds.
 */
export async function signGuideToken(
	key: CryptoKey,
	record: GuideDeliveryRecord,
	grantId: string,
): Promise<string> {
	const payload = encodePayload(record);
	const mac = new Uint8Array(
		await crypto.subtle.sign("HMAC", key, macInput(payload, grantId)),
	);
	return `${GUIDE_TOKEN_PREFIX}${encodeBase64url(payload)}.${encodeBase64url(mac)}`;
}

/**
 * Verify one token for one grant and return its record, or `undefined` for any refusal: more
 * than 766 characters, another prefix, a part count other than two, non-canonical base64url, a
 * MAC that is not 32 bytes, a payload length mismatch or trailing bytes, a path that is not
 * canonical, or a MAC that does not match. `crypto.subtle.verify` compares in constant time.
 * The caller compares the record with the live chain.
 */
export async function verifyGuideToken(
	key: CryptoKey,
	token: string,
	grantId: string,
): Promise<GuideDeliveryRecord | undefined> {
	if (
		token.length > GUIDE_TOKEN_MAX_LENGTH ||
		!token.startsWith(GUIDE_TOKEN_PREFIX)
	)
		return undefined;
	const parts = token.slice(GUIDE_TOKEN_PREFIX.length).split(".");
	if (parts.length !== 2) return undefined;
	const payload = decodeBase64url(parts[0] ?? "");
	const mac = decodeBase64url(parts[1] ?? "");
	if (payload === undefined || mac?.length !== GUIDE_TOKEN_KEY_BYTES)
		return undefined;
	const record = decodePayload(payload);
	if (record === undefined) return undefined;
	let input: Uint8Array<ArrayBuffer>;
	try {
		input = macInput(payload, grantId);
	} catch {
		return undefined;
	}
	return (await crypto.subtle.verify("HMAC", key, mac, input))
		? record
		: undefined;
}

/**
 * Verify the `guide_tokens` of one MCP mutation for the caller grant and return the set of
 * verified delivery records, as {@link guideRecordKey} keys. A malformed token, a bad MAC, a token
 * of another grant, and a repeated token count as absent; a repeated token is verified once. The
 * caller bounds `tokens` to 8 strings first, so this runs at most 8 MAC checks. The set says
 * nothing about the live chain; the gate compares it inside the write transaction.
 */
export async function verifyGuideTokens(
	key: CryptoKey,
	tokens: readonly string[],
	grantId: string,
): Promise<ReadonlySet<string>> {
	const verified = new Set<string>();
	for (const token of new Set(tokens)) {
		const record = await verifyGuideToken(key, token, grantId);
		if (record !== undefined) verified.add(guideRecordKey(record));
	}
	return verified;
}

/**
 * Imported HMAC key of one Vault instance, cached by its stored text value. A changed text
 * imports again. The cache never stores a text that does not decode to 32 bytes.
 */
export class GuideTokenKeyCache {
	/** Last imported key and the text it came from. */
	private cached: { text: string; key: Promise<CryptoKey> } | undefined;

	/** @param importKey - Key import port. Tests count imports with it. */
	constructor(
		private readonly importKey: (
			bytes: Uint8Array<ArrayBuffer>,
		) => Promise<CryptoKey> = importGuideTokenKey,
	) {}

	/** Return the imported key of `text`. Rejects when `text` does not decode to 32 bytes. */
	async key(text: string): Promise<CryptoKey> {
		if (this.cached?.text === text) return this.cached.key;
		const bytes = decodeGuideTokenKey(text);
		if (bytes === undefined) throw new RangeError("Guide token key is invalid");
		const key = this.importKey(bytes);
		this.cached = { text, key };
		try {
			return await key;
		} catch (error) {
			if (this.cached?.key === key) this.cached = undefined;
			throw error;
		}
	}
}

/** A content read result with the delivery record that the read transaction selected, if any. */
export type DeliveredRead<T> = T & { delivery?: GuideDelivery };

/**
 * Turn the delivery record of a committed read into `guide_token` for the caller grant and drop
 * the record and its key text from the result. The token signs exactly the record that the read
 * selected with its content, so a guide change after the read cannot raise its revision. A
 * result without a record passes unchanged.
 */
export async function deliverGuideToken(
	result: DeliveredRead<TextReadResult>,
	grantId: string,
	keys: Pick<GuideTokenKeyCache, "key">,
): Promise<TextReadResult> {
	if (!result.ok || result.delivery === undefined) return result;
	const { delivery, ...read } = result;
	const key = await keys.key(delivery.key);
	return {
		...read,
		guide_token: await signGuideToken(key, delivery.record, grantId),
	};
}
