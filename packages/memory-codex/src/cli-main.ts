/**
 * Process entry of the `vaultwire-memory` program in the plugin: `node dist/cli.js <command>`.
 * It runs the core program (`enroll`, `status`, `disconnect`, `flush`) for a plugin user, who
 * has no checkout. The enroll notice and the Stop report of the hooks name this file.
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";
import { main } from "@vaultwire/memory-core";

process.exitCode = await main(process.argv.slice(2), {
	program: fileURLToPath(import.meta.url),
});
