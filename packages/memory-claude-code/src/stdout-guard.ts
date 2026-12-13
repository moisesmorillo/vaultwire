/**
 * Standard output guard of the hook and MCP server processes. Their standard output carries
 * only hook JSON or JSON-RPC, so every `console` method that writes to standard output writes
 * to standard error instead. Each entry imports this module first, before any other module
 * runs, so a log line of a dependency at load time cannot break the protocol.
 * @packageDocumentation
 */

/** `console` methods that write to standard output in Node. */
const STDOUT_METHODS = [
	"log",
	"info",
	"debug",
	"trace",
	"dir",
	"table",
] as const;

/** Send every standard output method of `target` to its `error` method. */
export function guardStandardOutput(
	target: Pick<Console, "error" | (typeof STDOUT_METHODS)[number]>,
): void {
	const error = target.error.bind(target);
	for (const method of STDOUT_METHODS)
		(target as unknown as Record<string, unknown>)[method] = error;
}

guardStandardOutput(console);
