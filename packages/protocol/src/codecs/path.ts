import { PathSchema } from "@protocol/schemas/path";

/** Normalizes a relative path; throws ZodError when it violates path constraints. */
export function normalizePath(input: string): string {
	return PathSchema.parse(input);
}

/** Returns the normalized, Unicode-lowercase key for a relative path. */
export function pathKey(input: string): string {
	return PathSchema.parse(input).toLowerCase();
}

/**
 * Format a vault-relative path as an Obsidian open URI without a vault name.
 *
 * Validate and NFC-normalize the path before encoding it once. A literal `#`
 * can select an ambiguous heading target, so return no URI for that path.
 */
export function formatObsidianUri(input: string): string | undefined {
	const path = PathSchema.parse(input);
	if (path.includes("#")) return undefined;
	return `obsidian://open?path=${encodeURIComponent(path)}`;
}
