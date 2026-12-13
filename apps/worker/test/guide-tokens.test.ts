import {
	decodeGuideTokenKey,
	encodeGuideTokenKey,
	GUIDE_TOKEN_MAX_LENGTH,
	GuideTokenKeyCache,
	importGuideTokenKey,
	signGuideToken,
	verifyGuideToken,
} from "@worker/application/guide-tokens";
import { describe, expect, it } from "vitest";

/** Fixed 32-byte key text of every codec test. */
const KEY_TEXT = encodeGuideTokenKey(
	Uint8Array.from({ length: 32 }, (_, index) => index),
);

/** Delivery record of a nested guide at revision 7. */
const RECORD = {
	epoch: "0123456789abcdef0123456789abcdef",
	path: "Projects/Alpha/AGENTS.md",
	rev: 7,
};

/** Grant of the caller that received the guide. */
const GRANT = "grant-one";

/** Encode bytes as unpadded base64url, the token part alphabet. */
function base64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/** Decode one unpadded base64url token part for the mutation tests. */
function bytesOf(part: string): Uint8Array {
	const standard = part.replaceAll("-", "+").replaceAll("_", "/");
	const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
	return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

/** HMAC-SHA256 over the token MAC input, so a test can build a well-signed odd payload. */
async function macFor(
	key: CryptoKey,
	payload: Uint8Array,
	grant: string,
): Promise<string> {
	const domain = new TextEncoder().encode("vaultwire-guide-token-v1");
	const grantBytes = new TextEncoder().encode(grant);
	const input = new Uint8Array(
		domain.length + 1 + payload.length + 2 + grantBytes.length,
	);
	input.set(domain, 0);
	input[domain.length] = 0;
	input.set(payload, domain.length + 1);
	new DataView(input.buffer).setUint16(
		domain.length + 1 + payload.length,
		grantBytes.length,
	);
	input.set(grantBytes, domain.length + 1 + payload.length + 2);
	return base64url(
		new Uint8Array(await crypto.subtle.sign("HMAC", key, input)),
	);
}

/** Import the fixed key. */
async function fixedKey(): Promise<CryptoKey> {
	const bytes = decodeGuideTokenKey(KEY_TEXT);
	if (bytes === undefined) throw new Error("fixture key is invalid");
	return importGuideTokenKey(bytes);
}

describe("guide token key text", () => {
	it("encodes 32 bytes as 43 unpadded base64url characters and decodes them back", () => {
		const bytes = crypto.getRandomValues(new Uint8Array(32));
		const text = encodeGuideTokenKey(bytes);
		expect(text).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(decodeGuideTokenKey(text)).toEqual(bytes);
	});

	it.each([
		["an empty value", ""],
		["31 bytes", base64url(new Uint8Array(31))],
		["33 bytes", base64url(new Uint8Array(33))],
		["padding", `${KEY_TEXT}=`],
		["standard base64 characters", `${KEY_TEXT.slice(0, 42)}+`],
		["nonzero unused bits", `${KEY_TEXT.slice(0, 42)}B`],
		["whitespace", ` ${KEY_TEXT.slice(1)}`],
	])("rejects %s", (_case, value) => {
		expect(decodeGuideTokenKey(value)).toBeUndefined();
	});
});

describe("guide token codec", () => {
	it("round-trips a record for the same grant", async () => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		expect(token).toMatch(/^gt1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
		expect(await verifyGuideToken(key, token, GRANT)).toEqual(RECORD);
	});

	it("signs the known-answer vector of the spec MAC layout", async () => {
		// Computed outside the implementation: HMAC-SHA256 with key bytes 0..31 over
		// "vaultwire-guide-token-v1", 0x00, payload, u16be grant length, grant UTF-8.
		const key = await fixedKey();
		expect(await signGuideToken(key, RECORD, GRANT)).toBe(
			"gt1.ASNFZ4mrze8BI0VniavN7wAAAAAAAAAHABhQcm9qZWN0cy9BbHBoYS9BR0VOVFMubWQ.hzwU-LRQEcZFRdFHgc2c6fIYcsKQhLGAsINlvZMm8_s",
		);
	});

	it("computes the same MAC with the test helper as the signer (positive control)", async () => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		const [, payload, mac] = token.split(".") as [string, string, string];
		expect(await macFor(key, bytesOf(payload), GRANT)).toBe(mac);
	});

	it("signs the longest path within the token length bound", async () => {
		const key = await fixedKey();
		const path = `${"a".repeat(250)}/${"b".repeat(251)}/AGENTS.md`;
		expect(new TextEncoder().encode(path).byteLength).toBe(512);
		const record = { ...RECORD, path, rev: Number.MAX_SAFE_INTEGER };
		const token = await signGuideToken(key, record, GRANT);
		expect(token.length).toBe(GUIDE_TOKEN_MAX_LENGTH);
		expect(GUIDE_TOKEN_MAX_LENGTH).toBe(766);
		expect(await verifyGuideToken(key, token, GRANT)).toEqual(record);
	});

	it("rejects another grant", async () => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		expect(await verifyGuideToken(key, token, "grant-two")).toBeUndefined();
	});

	it("rejects another key", async () => {
		const token = await signGuideToken(await fixedKey(), RECORD, GRANT);
		const other = await importGuideTokenKey(new Uint8Array(32));
		expect(await verifyGuideToken(other, token, GRANT)).toBeUndefined();
	});

	it.each([
		["path", { path: "Projects/Beta/AGENTS.md" }],
		["revision", { rev: 8 }],
		["epoch", { epoch: "f".repeat(32) }],
	])(
		"rejects a token whose payload names another %s",
		async (_case, change) => {
			const key = await fixedKey();
			const token = await signGuideToken(key, RECORD, GRANT);
			const forged = await signGuideToken(key, { ...RECORD, ...change }, GRANT);
			const [prefix, , mac] = token.split(".");
			const [, payload] = forged.split(".");
			expect(
				await verifyGuideToken(key, `${prefix}.${payload}.${mac}`, GRANT),
			).toBeUndefined();
		},
	);

	it.each([
		["a wrong prefix", (token: string) => `gt2${token.slice(3)}`],
		["a missing prefix", (token: string) => token.slice(4)],
		[
			"padding on the payload",
			(token: string) => insertAfterPayload(token, "="),
		],
		["padding on the MAC", (token: string) => `${token}=`],
		[
			"a standard base64 character",
			(token: string) => `${token.slice(0, 6)}+${token.slice(7)}`,
		],
		["a space", (token: string) => `${token} `],
		["a fourth part", (token: string) => `${token}.AA`],
		["an empty payload", (token: string) => `gt1..${token.split(".")[2]}`],
		["a short MAC", (token: string) => token.slice(0, -1)],
		["a long MAC", (token: string) => `${token}A`],
	])("rejects %s", async (_case, mutate) => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		expect(await verifyGuideToken(key, mutate(token), GRANT)).toBeUndefined();
	});

	it("rejects nonzero unused bits in the payload text", async () => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		const [prefix, payload, mac] = token.split(".") as [string, string, string];
		const bytes = bytesOf(payload);
		expect(bytes.length % 3).not.toBe(0);
		const alphabet =
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
		const last = alphabet.indexOf(payload.at(-1) ?? "A");
		const altered = `${payload.slice(0, -1)}${alphabet[last + 1]}`;
		expect(bytesOf(altered)).toEqual(bytes);
		expect(
			await verifyGuideToken(key, `${prefix}.${altered}.${mac}`, GRANT),
		).toBeUndefined();
	});

	it.each([
		["a length field above the path bytes", 1],
		["a length field below the path bytes (trailing bytes)", -1],
	])("rejects %s even with a valid MAC", async (_case, delta) => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		const payload = bytesOf(token.split(".")[1] ?? "");
		const view = new DataView(payload.buffer);
		view.setUint16(24, view.getUint16(24) + delta);
		const mac = await macFor(key, payload, GRANT);
		expect(
			await verifyGuideToken(key, `gt1.${base64url(payload)}.${mac}`, GRANT),
		).toBeUndefined();
	});

	it("rejects an extra trailing byte even with a valid MAC", async () => {
		const key = await fixedKey();
		const token = await signGuideToken(key, RECORD, GRANT);
		const payload = bytesOf(token.split(".")[1] ?? "");
		const longer = new Uint8Array(payload.length + 1);
		longer.set(payload);
		const mac = await macFor(key, longer, GRANT);
		expect(
			await verifyGuideToken(key, `gt1.${base64url(longer)}.${mac}`, GRANT),
		).toBeUndefined();
	});

	it("rejects a well-signed payload whose path is not canonical", async () => {
		const key = await fixedKey();
		const path = new TextEncoder().encode("a//AGENTS.md");
		const payload = new Uint8Array(26 + path.length);
		payload.set(bytesOf(base64url(new Uint8Array(16))), 0);
		new DataView(payload.buffer).setBigUint64(16, 1n);
		new DataView(payload.buffer).setUint16(24, path.length);
		payload.set(path, 26);
		const mac = await macFor(key, payload, GRANT);
		expect(
			await verifyGuideToken(key, `gt1.${base64url(payload)}.${mac}`, GRANT),
		).toBeUndefined();
	});

	it("rejects a token over 766 characters before decoding", async () => {
		const key = await fixedKey();
		const path = `${"a".repeat(250)}/${"b".repeat(251)}/AGENTS.md`;
		const token = await signGuideToken(key, { ...RECORD, path }, GRANT);
		expect(await verifyGuideToken(key, `${token}A`, GRANT)).toBeUndefined();
		expect(
			await verifyGuideToken(key, "A".repeat(10_000), GRANT),
		).toBeUndefined();
	});

	it("refuses to sign a record outside the token bounds", async () => {
		const key = await fixedKey();
		await expect(
			signGuideToken(key, { ...RECORD, epoch: "XYZ" }, GRANT),
		).rejects.toThrow();
		await expect(
			signGuideToken(key, { ...RECORD, rev: 0 }, GRANT),
		).rejects.toThrow();
		await expect(
			signGuideToken(key, { ...RECORD, path: `${"a".repeat(513)}.md` }, GRANT),
		).rejects.toThrow();
	});
});

describe("guide token key cache", () => {
	it("imports a key text once and imports again only for another text", async () => {
		const imported: Uint8Array[] = [];
		const cache = new GuideTokenKeyCache(async (bytes) => {
			imported.push(bytes);
			return importGuideTokenKey(bytes);
		});
		const first = await cache.key(KEY_TEXT);
		expect(await cache.key(KEY_TEXT)).toBe(first);
		const other = encodeGuideTokenKey(new Uint8Array(32).fill(9));
		expect(await cache.key(other)).not.toBe(first);
		expect(imported).toHaveLength(2);
	});

	it("rejects a key text that does not decode to 32 bytes", async () => {
		const cache = new GuideTokenKeyCache();
		await expect(cache.key("short")).rejects.toThrow();
	});
});

/** Put `suffix` at the end of the payload part of `token`. */
function insertAfterPayload(token: string, suffix: string): string {
	const [prefix, payload, mac] = token.split(".");
	return `${prefix}.${payload}${suffix}.${mac}`;
}
