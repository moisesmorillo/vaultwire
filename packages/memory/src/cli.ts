#!/usr/bin/env node
/**
 * Program entry of the npm package, for `npx`. It runs the same commands as the program bundle of
 * each host package.
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";
import { main } from "@vaultwire/memory-core";

process.exitCode = await main(process.argv.slice(2), {
	program: fileURLToPath(import.meta.url),
});
