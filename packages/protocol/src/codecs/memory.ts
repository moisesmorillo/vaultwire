/**
 * Executable helpers of the memory contracts: Git remote normalization, the OAuth issuance
 * matrix, and the capture key acceptance window.
 * @packageDocumentation
 */
import {
	MemoryCaptureKeySchema,
	MemoryScopeSchema,
} from "@protocol/schemas/memory";
import type {
	MemoryRole,
	NormalizedGitRemote,
	NormalizedGitRemoteResult,
} from "@protocol/types/memory";

/**
 * The host list of the pilot. Normalization no longer uses it: every valid DNS host can bind.
 * The export stays so that the package API only grows.
 * @deprecated Pass an explicit list to {@link normalizeGitRemote} when a caller needs one.
 */
export const MEMORY_REMOTE_HOSTS: readonly string[] = ["github.com"];

/** One lowercase DNS label, with at most 63 ASCII characters and no outer hyphen. */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Accept dotted DNS names without a trailing dot. A bare IPv4 address cannot identify a repository host. */
function isRepositoryHost(host: string): boolean {
	if (host.length > 253 || !host.includes(".")) return false;
	const labels = host.split(".");
	if (!labels.every((label) => HOST_LABEL.test(label))) return false;
	return !(
		labels.length === 4 &&
		labels.every((label) => /^\d{1,3}$/.test(label) && Number(label) <= 255)
	);
}

/** Longest raw remote, in UTF-8 bytes, that normalization reads. */
const MAX_REMOTE_BYTES = 2048;

/** Default port of each accepted URL scheme. Any other explicit port is malformed. */
const DEFAULT_PORTS: Readonly<Record<string, string>> = {
	https: "443",
	ssh: "22",
};

/** Allowed characters for an owner or repository name. The path parser also rejects dot segments. */
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Capture keys older than this many milliseconds are outside the acceptance window. */
const CAPTURE_KEY_MAX_AGE_MS = 25 * 86_400_000;

/** Capture keys at most this many milliseconds in the future stay inside the window. */
const CAPTURE_KEY_MAX_SKEW_MS = 5 * 60_000;

/** Whether `value` holds a C0 control character or DEL. */
function hasControlCharacter(value: string): boolean {
	return [...value].some((character) => {
		const code = character.codePointAt(0) ?? 0;
		return code < 0x20 || code === 0x7f;
	});
}

/**
 * Split a raw `owner/repo` path into one normalized identity. Removes one trailing slash and
 * then one `.git` suffix. Returns `null` for any other shape.
 */
function parseRepositoryPath(
	host: string,
	rawPath: string,
): NormalizedGitRemote | null {
	let path = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
	if (path.endsWith(".git")) path = path.slice(0, -".git".length);
	const segments = path.split("/");
	if (segments.length !== 2) return null;
	const [owner, repo] = segments;
	if (
		!owner ||
		!repo ||
		!segments.every(
			(segment) => SEGMENT.test(segment) && segment !== "." && segment !== "..",
		)
	)
		return null;
	return {
		host,
		owner,
		repo,
		key: `${host}/${owner.toLowerCase()}/${repo.toLowerCase()}`,
		display: `${host}/${owner}/${repo}`,
	};
}

/**
 * Normalize a Git remote to one host and repository identity.
 *
 * Accepts SCP-style SSH (`git@host:org/repo.git`), `ssh://` and `https://` URLs. Equivalent
 * forms give one lowercase `key` on every host. `display` keeps
 * the original case for the stable folder label. The function drops user information and
 * never returns it, so no record holds credentials.
 *
 * Refusal reasons:
 * - `local_path`: a local path or alias.
 * - `unsupported_scheme`: a scheme other than `https` and `ssh`.
 * - `unknown_host`: an invalid DNS name, a single label, an IPv4 address or a host outside the supplied list.
 * - `malformed`: whitespace, control characters, backslashes, query, fragment, a port other
 *   than the default, dot segments, percent-encoding, or not exactly two path segments. A remote is a hint,
 * never a credential: the caller still checks the owner-approved binding.
 *
 * @param remote - Raw remote as the host read it.
 * @param allowedHosts - Optional list of lowercase names that further restricts valid DNS hosts.
 */
export function normalizeGitRemote(
	remote: string,
	allowedHosts?: readonly string[],
): NormalizedGitRemoteResult {
	if (
		remote.length === 0 ||
		new TextEncoder().encode(remote).byteLength > MAX_REMOTE_BYTES ||
		/[\s\\?#]/.test(remote) ||
		hasControlCharacter(remote)
	)
		return { ok: false, reason: "malformed" };
	const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(remote)?.[1];
	let host: string;
	let rawPath: string;
	if (scheme !== undefined) {
		const lowerScheme = scheme.toLowerCase();
		const defaultPort = DEFAULT_PORTS[lowerScheme];
		if (defaultPort === undefined)
			return { ok: false, reason: "unsupported_scheme" };
		const rest = remote.slice(scheme.length + "://".length);
		const slash = rest.indexOf("/");
		if (slash < 0) return { ok: false, reason: "malformed" };
		const authority = rest.slice(rest.lastIndexOf("@", slash) + 1, slash);
		const hostPort = /^([A-Za-z0-9.-]+)(?::([0-9]+))?$/.exec(authority);
		if (!hostPort?.[1]) return { ok: false, reason: "malformed" };
		host = hostPort[1].toLowerCase();
		if (hostPort[2] !== undefined && hostPort[2] !== defaultPort)
			return { ok: false, reason: "malformed" };
		rawPath = rest.slice(slash + 1);
	} else {
		const scp = /^(?:[^@/:]+@)?([A-Za-z0-9.-]+):(.*)$/.exec(remote);
		if (!scp?.[1] || remote.startsWith(".") || remote.startsWith("/"))
			return { ok: false, reason: "local_path" };
		host = scp[1].toLowerCase();
		rawPath = scp[2] ?? "";
	}
	if (!isRepositoryHost(host) || (allowedHosts && !allowedHosts.includes(host)))
		return { ok: false, reason: "unknown_host" };
	const identity = parseRepositoryPath(host, rawPath);
	return identity
		? { ok: true, remote: identity }
		: { ok: false, reason: "malformed" };
}

/**
 * Map granted scopes to one row of the issuance matrix. Only `{memory:recall}` (recall),
 * `{memory:recall, memory:capture}` (adapter), and `{memory:import}` (importer) give a role.
 * Any other set, a duplicate, or a non-memory scope returns `null`, so the caller refuses it.
 */
export function memoryRoleForScopes(
	scopes: readonly string[],
): MemoryRole | null {
	if (new Set(scopes).size !== scopes.length) return null;
	if (!scopes.every((scope) => MemoryScopeSchema.safeParse(scope).success))
		return null;
	const set = new Set(scopes);
	if (set.size === 1 && set.has("memory:recall")) return "recall";
	if (set.size === 2 && set.has("memory:recall") && set.has("memory:capture"))
		return "adapter";
	if (set.size === 1 && set.has("memory:import")) return "importer";
	return null;
}

/**
 * Whether a capture key's UUIDv7 timestamp lies in `[now − 25 days, now + 5 minutes]`
 * (spec §6.4). The server looks up the receipt first. This check applies only to a key with no
 * receipt. Outside the window, that key gets `409 operation_expired`.
 *
 * @param key - Capture key. A value that is not a canonical UUIDv7 returns `false`.
 * @param now - Current time in Unix milliseconds.
 */
export function isMemoryCaptureKeyInWindow(key: string, now: number): boolean {
	if (!MemoryCaptureKeySchema.safeParse(key).success) return false;
	const timestamp = Number.parseInt(key.replaceAll("-", "").slice(0, 12), 16);
	return (
		timestamp >= now - CAPTURE_KEY_MAX_AGE_MS &&
		timestamp <= now + CAPTURE_KEY_MAX_SKEW_MS
	);
}
