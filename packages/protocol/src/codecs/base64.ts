/** Standard base64 alphabet (RFC 4648 section 4), in value order. */
const BASE64_ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Characters allowed before padding. The pattern is linear and has no backtracking. */
const BASE64_BODY = /^[A-Za-z0-9+/]*$/;

/** Bytes per `String.fromCharCode` call, so encoding never exceeds the argument limit. */
const ENCODE_CHUNK_BYTES = 0x8000;

/**
 * Return the decoded byte count of strict standard base64 text, or undefined when the text is
 * not strict. Strict text uses the RFC 4648 alphabet and a length that is a multiple of 4. It has
 * at most two `=` padding characters, at the end only, and zero unused bits before the padding.
 * Thus each byte sequence has exactly one accepted encoding. The function refuses whitespace,
 * URL-safe letters, and missing padding. It allocates no decoded bytes.
 */
export function strictBase64DecodedLength(value: string): number | undefined {
	if (value.length % 4 !== 0) return undefined;
	const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
	const body = value.slice(0, value.length - padding);
	if (!BASE64_BODY.test(body)) return undefined;
	if (padding > 0) {
		const last = BASE64_ALPHABET.indexOf(body.charAt(body.length - 1));
		const unusedBits = padding === 2 ? 0x0f : 0x03;
		if ((last & unusedBits) !== 0) return undefined;
	}
	return (value.length / 4) * 3 - padding;
}

/**
 * Decode strict standard base64 text into exactly its bytes.
 * Throws a `RangeError` when `strictBase64DecodedLength` refuses the text, so a caller never
 * receives bytes from lenient decoding.
 */
export function decodeStrictBase64(value: string): Uint8Array<ArrayBuffer> {
	const length = strictBase64DecodedLength(value);
	if (length === undefined) throw new RangeError("Text is not strict base64");
	const binary = atob(value);
	const bytes = new Uint8Array(length);
	for (let index = 0; index < length; index += 1)
		bytes[index] = binary.charCodeAt(index);
	return bytes;
}

/** Encode bytes as standard padded base64 in bounded chunks. */
export function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.byteLength; index += ENCODE_CHUNK_BYTES)
		binary += String.fromCharCode(
			...bytes.subarray(index, index + ENCODE_CHUNK_BYTES),
		);
	return btoa(binary);
}
