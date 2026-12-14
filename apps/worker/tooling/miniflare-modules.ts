/**
 * Explicit Miniflare module list of a Wrangler dry-run bundle, shared by the local Worker
 * runners (`memory-measure/worker.ts` and `memory-profile/local.ts`).
 *
 * The Worker bundle imports image and Markdown assets next to `index.js`. Miniflare 5 cannot
 * convert the Miniflare 4 `modulesRules` option, and `modules: true` with a `scriptPath` leaves
 * the assets unknown, so workerd fails to start with "internal error". An explicit list with one
 * type per file starts it.
 *
 * Node runs `memory-profile/local.ts` without the workspace aliases, so this file imports only
 * Node built-ins.
 * @packageDocumentation
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** One Miniflare module: its type and its absolute path inside the bundle folder. */
export interface BundleModule {
	/** `ESModule` for the entry, `Data` for a binary asset, `Text` for a text asset. */
	type: "ESModule" | "Data" | "Text";
	/** Absolute path of the file. */
	path: string;
}

/** File names that a dry run writes next to the modules and that are not modules. */
function isModuleFile(name: string): boolean {
	return !name.endsWith(".map") && name !== "README.md";
}

/** Module type of one bundle file name. */
function moduleType(name: string): BundleModule["type"] {
	if (name === "index.js") return "ESModule";
	return /\.(?:png|ico|jpe?g|gif|webp|wasm|bin)$/.test(name) ? "Data" : "Text";
}

/**
 * Modules of the dry-run bundle in `bundle`, with `index.js` first, as Miniflare needs the entry
 * first. Throws when the folder has no `index.js`.
 */
export async function bundleModules(bundle: string): Promise<BundleModule[]> {
	const names = (await readdir(bundle)).filter(isModuleFile);
	if (!names.includes("index.js"))
		throw new Error("The dry-run bundle has no index.js entry.");
	return [
		{ type: "ESModule", path: join(bundle, "index.js") },
		...names
			.filter((name) => name !== "index.js")
			.map((name) => ({ type: moduleType(name), path: join(bundle, name) })),
	];
}
