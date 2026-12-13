/**
 * Process entry of the `vaultwire-memory` program, apart from the bin file, so tests can run
 * it with a fake runtime and output.
 * @packageDocumentation
 */
import { type CliOutput, runCli } from "@memory-core/cli";
import { settlePendingFlush } from "@memory-core/flush";
import { settlePendingRefresh } from "@memory-core/oauth";
import { defaultRuntime, type MemoryRuntime } from "@memory-core/runtime";

/**
 * Run one `vaultwire-memory` command and return its exit code (see {@link runCli}). Before it
 * returns, it waits up to 10 seconds each for flush work and for a token refresh that are
 * still running, so the bin follows the same exit contract as a hook wrapper.
 *
 * @param args - Arguments after the program name.
 * @param options - Working directory (default `process.cwd()`), output (default standard
 *   output), and runtime factory (default {@link defaultRuntime}, the real user stores).
 */
export async function main(
	args: readonly string[],
	options: {
		cwd?: string;
		output?: CliOutput;
		runtime?: () => Promise<MemoryRuntime>;
	} = {},
): Promise<number> {
	const output = options.output ?? {
		print: (line: string) => {
			process.stdout.write(`${line}\n`);
		},
	};
	const runtime = await (options.runtime ?? defaultRuntime)();
	const code = await runCli(args, runtime, {
		cwd: options.cwd ?? process.cwd(),
		output,
	});
	await settlePendingFlush(10_000);
	await settlePendingRefresh(10_000);
	return code;
}
