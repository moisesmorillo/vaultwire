/**
 * The one inline stylesheet of the pages without a console script, and its hash for a Content
 * Security Policy.
 * @packageDocumentation
 */
import { PAGES_CSS } from "@vaultwire/ui";
import { sha256Sync } from "@worker/application/sha256";

/**
 * Complete content of the `<style>` element of each page. It is a build-time constant of the
 * design system. No request value may enter it, because the policy allows it by its hash.
 */
export const PAGE_CSS = PAGES_CSS;

/** Cached result of {@link pageStyleSource}. One Worker isolate computes it once. */
let styleSource: string | undefined;

/**
 * CSP source expression that allows exactly {@link PAGE_CSS}: `'sha256-<base64>'`.
 *
 * The Worker computes the hash from the sheet, so a change of the design system needs no
 * edit here. The sheet is a constant, so the result equals a hash that a build step writes.
 * The first call hashes about 30 KB in the isolate. Later calls return the cached value.
 */
export function pageStyleSource(): string {
	if (styleSource === undefined) {
		const digest = sha256Sync(new TextEncoder().encode(PAGE_CSS));
		styleSource = `'sha256-${btoa(String.fromCharCode(...digest))}'`;
	}
	return styleSource;
}
