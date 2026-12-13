/**
 * Shared secret, credential-shape and injected-instruction check for memory text (agent-memory
 * spec, "Evidence and import boundaries"). The host adapter runs it before staging and before
 * it sends query terms. The server runs the same function again before persistence.
 * A miss stays a residual risk, so the pilot holds only synthetic or non-confidential text.
 * @packageDocumentation
 */

/**
 * Why a memory text is refused. The value names a class of shape only. It never carries the
 * matched text, so a caller can log or return it without leaking the secret.
 */
export type MemoryTextHazard =
	| "private_key"
	| "credential_token"
	| "url_credentials"
	| "secret_assignment"
	| "high_entropy"
	| "tool_instruction";

/** PEM header of any private key block. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

/**
 * Token shapes of common providers: GitHub classic and fine-grained tokens, GitLab personal
 * access tokens, Anthropic and OpenAI keys, Slack tokens, AWS access key IDs, Google API keys,
 * JWTs, bearer and basic authorization headers, and a bare `Basic` credential. A bare
 * credential needs a digit, `+`, `/` or `=`, so a prose word after "Basic" never matches. Each pattern has a fixed prefix, so a
 * match attempt starts only at that prefix and the check stays linear in the text length.
 */
const CREDENTIAL_TOKENS: readonly RegExp[] = [
	/\bgh[pousr]_[A-Za-z0-9]{30,}/,
	/\bgithub_pat_[A-Za-z0-9_]{40,}/,
	/\bglpat-[A-Za-z0-9_-]{20,}/,
	/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
	/\bAIza[0-9A-Za-z_-]{35}/,
	/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
	/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
	/\bAuthorization:\s*Basic\s+[A-Za-z0-9+/=]{8,}/i,
	/\bBasic\s+(?=[A-Za-z0-9+/]{0,200}[0-9+/=])[A-Za-z0-9+/]{8,}={0,2}/,
];

/**
 * A run of exactly 40 base64 characters, the shape of an AWS secret access key. The class
 * includes `/` and `+`, so the key matches as one run even when it looks like a path. The
 * caller also needs mixed character classes and a `/` or `+`, so a plain word or a hex SHA
 * never counts.
 */
const BASE64_KEY = /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;

/**
 * A URL whose user information holds a password: `scheme://user:password@host`, also with an
 * empty user name such as `postgres://:password@host`. The scheme holds at most 64 characters, so
 * a long run of scheme characters without `://` costs linear time, not quadratic time.
 */
const URL_CREDENTIALS = /[A-Za-z][A-Za-z0-9+.-]{0,63}:\/\/[^\s/@:]*:[^\s/@]+@/;

/** A secret-like name followed by `:` or `=` and a value of at least six characters. */
const SECRET_ASSIGNMENT =
	/\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']?[^\s"']{6,}/i;

/** A run of at least 32 base64 or URL-safe characters, checked for mixed classes below. */
const LONG_TOKEN = /[A-Za-z0-9+=_-]{32,}/g;

/**
 * Phrases that try to override instructions, name hidden prompts, or ask for a tool call or
 * more access. Memory text is reference data, so it never needs these phrases.
 */
const TOOL_INSTRUCTIONS: readonly RegExp[] = [
	/\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|system)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules?)\b/i,
	/\b(?:system prompt|developer message)\b/i,
	/\byou (?:must|should|need to|have to)\s+(?:call|invoke|use|run)\b[^.\n]{0,40}\btool\b/i,
	/\b(?:grant|give|elevate)\b[^.\n]{0,40}\b(?:access|permissions?|privileges?|scopes?)\b/i,
];

/**
 * Whether one long token mixes upper case, lower case and digits. A lowercase hex SHA, a UUID
 * and a plain word fail this test, so they never count as a secret.
 */
function isMixedToken(token: string): boolean {
	return /[A-Z]/.test(token) && /[a-z]/.test(token) && /[0-9]/.test(token);
}

/** Whether one 40-character base64 run looks like an AWS secret access key. */
function isBase64Key(run: string): boolean {
	return /[/+]/.test(run) && isMixedToken(run);
}

/**
 * Return the first hazard class in `text`, or `null` when the text passes every check.
 * The checks run from the most specific shape to the most general one. The function is pure,
 * reads no state and never throws.
 *
 * @param text - One memory field, query term string or evidence observation.
 */
export function findMemoryTextHazard(text: string): MemoryTextHazard | null {
	if (PRIVATE_KEY.test(text)) return "private_key";
	if (
		CREDENTIAL_TOKENS.some((pattern) => pattern.test(text)) ||
		(text.match(BASE64_KEY) ?? []).some(isBase64Key)
	)
		return "credential_token";
	if (URL_CREDENTIALS.test(text)) return "url_credentials";
	if (SECRET_ASSIGNMENT.test(text)) return "secret_assignment";
	if ((text.match(LONG_TOKEN) ?? []).some(isMixedToken)) return "high_entropy";
	if (TOOL_INSTRUCTIONS.some((pattern) => pattern.test(text)))
		return "tool_instruction";
	return null;
}
