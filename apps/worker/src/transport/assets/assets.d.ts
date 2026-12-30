/**
 * Binary asset bundled by the Wrangler `Data` module rule.
 * The default export holds the raw file bytes. Workers loads it once per isolate.
 */
declare module "*.png" {
	/** Raw PNG bytes of the bundled file. */
	const bytes: ArrayBuffer;
	export default bytes;
}

/**
 * ICO container bundled by the same Wrangler `Data` module rule.
 * The default export holds the raw file bytes.
 */
declare module "*.ico" {
	/** Raw ICO bytes of the bundled file. */
	const bytes: ArrayBuffer;
	export default bytes;
}

/**
 * Markdown file bundled by the Wrangler `Text` module rule. That rule also lists the Wrangler
 * default Text globs (`.txt`, `.html`), because a custom rule replaces the default globs.
 * The default export holds the file text, decoded as UTF-8. Workers loads it once per isolate.
 */
declare module "*.md" {
	/** Full UTF-8 text of the bundled file. */
	const text: string;
	export default text;
}

/**
 * Text file bundled by the Wrangler `Text` module rule: the build output of the owner console.
 * The default export holds the file text, decoded as UTF-8.
 */
declare module "*.txt" {
	/** Full UTF-8 text of the bundled file. */
	const text: string;
	export default text;
}
