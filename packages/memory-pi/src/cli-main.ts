/**
 * Process entry of the `vaultwire-memory` program in the Pi package:
 * `node dist/cli.js <command>`. It runs the core program (`enroll`, `status`, `disconnect`,
 * `flush`) for a Pi user without a checkout. The enroll notice and the flush hint name it.
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";
import { main } from "@vaultwire/memory-core";

process.exitCode = await main(process.argv.slice(2), {
	program: fileURLToPath(import.meta.url),
});
