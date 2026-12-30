/**
 * HTML escaping for the server-rendered pages. Each value from a request, the provider or the
 * Vault goes through {@link escapeHtml} before it enters markup.
 * @packageDocumentation
 */

/** Characters that HTML text and double-quoted attribute values must escape, with their entities. */
const HTML_ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

/**
 * Escape text for HTML element content and for double-quoted attribute values. The result is
 * not safe in an unquoted attribute, a URL attribute, a `style` or a `script` element.
 */
export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? "");
}
