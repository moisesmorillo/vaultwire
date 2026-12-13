/**
 * Storage-free rules of memory capture (agent-memory spec, "Wire operations and revision rules"
 * and "Evidence and import boundaries"). They hold the server content and evidence checks, the
 * Markdown form of evidence, the transition fingerprint state and the receipt fingerprint.
 * Infrastructure reads the rows. Transport maps replies to HTTP.
 * @packageDocumentation
 */
import {
	findMemoryTextHazard,
	type MemoryCaptureCandidate,
	type MemoryCaptureRequest,
} from "@vaultwire/protocol";
import { sha256Sync } from "@worker/application/sha256";

/** Condition and conclusion of one recalled record, as the registry holds them. */
export type RecalledText = Readonly<{ condition: string; conclusion: string }>;

/**
 * Normalize text for equality checks against recalled text. The result is NFC, lower case and
 * trimmed, with each white space run as one space. The adapter uses the same rule.
 */
export function comparableMemoryText(text: string): string {
	return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Every text field of a capture candidate, for the secret and instruction check. */
function candidateTexts(candidate: MemoryCaptureCandidate): string[] {
	return [
		candidate.condition,
		candidate.learning,
		candidate.source,
		...candidate.evidence.flatMap((item) =>
			item.type === "test"
				? [item.command, item.observation]
				: [item.observation],
		),
	];
}

/**
 * Whether one capture request passes the server content checks. It fails when:
 * - A text field has a secret, credential or instruction shape (`findMemoryTextHazard`).
 * - A `user_statement` attestation names a turn other than the request turn.
 * - `learning` equals the condition or conclusion of a recalled record (an injected fact).
 * - Every evidence observation only repeats recalled text (recalled-only evidence).
 *
 * The server cannot reach the repository. So it trusts the adapter attestation of `test` and
 * `commit` evidence. The schema already matched each attestation type to its evidence item.
 *
 * @param recalled - Condition and conclusion of each recalled record that is still current.
 */
export function passesCaptureContentChecks(
	request: MemoryCaptureRequest,
	recalled: readonly RecalledText[],
): boolean {
	const { candidate } = request;
	if (candidateTexts(candidate).some((text) => findMemoryTextHazard(text)))
		return false;
	if (
		request.attestation.some(
			(item) =>
				item.type === "user_statement" && item.observed_turn !== request.turn,
		)
	)
		return false;
	const recalledTexts = recalled.flatMap((row) => [
		comparableMemoryText(row.condition),
		comparableMemoryText(row.conclusion),
	]);
	if (recalledTexts.length === 0) return true;
	if (recalledTexts.includes(comparableMemoryText(candidate.learning)))
		return false;
	return !candidate.evidence.every((item) => {
		const observation = comparableMemoryText(item.observation);
		return recalledTexts.some(
			(text) => text === observation || text.includes(observation),
		);
	});
}

/**
 * The evidence section of a memory note: one Markdown list line for each item. A line break in
 * a field continues the list item with two spaces, so no evidence line can start a heading.
 */
export function captureEvidenceMarkdown(
	evidence: MemoryCaptureCandidate["evidence"],
): string {
	/** Indent each later line by two spaces, so a multi-line value stays in its list item. */
	const indent = (text: string) => text.replaceAll("\n", "\n  ");
	return evidence
		.map((item) => {
			if (item.type === "test")
				return `- Test \`${indent(item.command)}\` ${item.outcome === "pass" ? "passed" : "failed"}: ${indent(item.observation)}`;
			if (item.type === "commit")
				return `- Commit ${item.sha}: ${indent(item.observation)}`;
			return `- User statement: ${indent(item.observation)}`;
		})
		.join("\n");
}

/**
 * Fingerprint state of the transition table, from the ledger states of every record in the
 * scope with the same fingerprint:
 * - `current`: one row is `current` or `suppressed` (a head that the owner must review).
 * - `retired`: one row is `retired` or `withdrawn`.
 * - `superseded`: every row is `superseded`.
 * - `none`: no row.
 */
export function captureFingerprintState(
	states: readonly string[],
): "none" | "current" | "retired" | "superseded" {
	if (states.some((state) => state === "current" || state === "suppressed"))
		return "current";
	if (states.some((state) => state === "retired" || state === "withdrawn"))
		return "retired";
	return states.length > 0 ? "superseded" : "none";
}

/**
 * Receipt payload fingerprint of one request: lowercase hex SHA-256 of its parsed JSON. The
 * schema output has a fixed key order, so one request always gives one fingerprint.
 */
export function captureRequestFingerprint(
	request: MemoryCaptureRequest,
): string {
	return Array.from(
		sha256Sync(new TextEncoder().encode(JSON.stringify(request))),
		(byte) => byte.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * Format one canonical lowercase UUIDv7: the 48-bit Unix millisecond time `at`, version 7, the
 * RFC 9562 variant, and 74 random bits from `random`. Memory and conflict IDs use it, so their
 * age is readable, as for operation keys.
 *
 * @param at - Unix milliseconds, a safe nonnegative integer below 2^48.
 * @param random - Fills its argument with random bytes and returns it.
 */
export function memoryUuidV7(
	at: number,
	random: (bytes: Uint8Array) => Uint8Array,
): string {
	const bytes = random(new Uint8Array(16));
	const time = at.toString(16).padStart(12, "0").slice(-12);
	for (let index = 0; index < 6; index += 1)
		bytes[index] = Number.parseInt(time.slice(index * 2, index * 2 + 2), 16);
	bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
	bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
	const hex = Array.from(bytes, (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
