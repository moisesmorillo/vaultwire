import { PathSchema } from "@protocol/schemas/path";

/** Obsidian plugin action registered by the Vaultwire client for exact note opening. */
export const OBSIDIAN_OPEN_ACTION = "vaultwire/open";

/** Normalizes a relative path; throws ZodError when it violates path constraints. */
export function normalizePath(input: string): string {
	return PathSchema.parse(input);
}

/** Returns the normalized, Unicode-lowercase key for a relative path. */
export function pathKey(input: string): string {
	return PathSchema.parse(input).toLowerCase();
}

/**
 * Format a vault-relative path as `obsidian://open?file=` without a vault name.
 *
 * Validate and NFC-normalize the path before one encoding pass. Return no URI
 * for literal `#`, encoded slash/dot/backslash markers, or an unpaired surrogate.
 */
export function formatObsidianUri(input: string): string | undefined {
	const path = PathSchema.parse(input);
	if (path.includes("#") || /%(?:2f|5c|2e)/i.test(path)) return undefined;
	try {
		return `obsidian://open?file=${encodeURIComponent(path)}`;
	} catch (error) {
		if (error instanceof URIError) return undefined;
		throw error;
	}
}
