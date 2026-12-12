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
