/**
 * Process entry of the detached retry: `node dist/retry.js <kind> <session key>`. A hook starts
 * it for staged entries that a flush left. It has no standard streams, sends the entries one
 * time, and ends by itself at the core process limit at the latest.
 * @packageDocumentation
 */
import { runRetryProcess } from "@vaultwire/memory-core";

await runRetryProcess(process.argv.slice(2));
process.exit(0);
