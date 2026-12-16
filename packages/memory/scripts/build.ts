/**
 * Build the npm package in `dist/package` and its tarball in `dist/`. Run with Bun:
 * `bun scripts/build.ts`.
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";
import { assemblePackage, sourceVersion } from "@memory-package/assemble";

await assemblePackage(
	fileURLToPath(new URL("../dist/package", import.meta.url)),
	await sourceVersion(),
);
