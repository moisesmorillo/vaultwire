/**
 * Process entry of the `vaultwire-memory` program, apart from the bin file, so tests can run
 * it with a fake runtime and output.
 * @packageDocumentation
 */
import { createInterface } from "node:readline";
import { type CliOutput, type Question, runCli } from "@memory-core/cli";
import { settlePendingFlush } from "@memory-core/flush";
import { settlePendingRefresh } from "@memory-core/oauth";
import { defaultRuntime, type MemoryRuntime } from "@memory-core/runtime";

/**
 * Question that reads one line from `input` and writes its text to `output`. It returns
 * `undefined` on EOF, Ctrl+C or cancellation. Private input uses raw mode without echo.
 */
export function terminalQuestion(
	input: NodeJS.ReadableStream,
	output: NodeJS.WritableStream,
): Question {
	return (text, signal) =>
		new Promise((resolve) => {
			const lines = signal
				? createInterface({ input, terminal: true, signal })
				: createInterface({ input, output });
			lines.once("close", () => resolve(undefined));
			lines.question(text, (answer) => {
				resolve(answer);
				lines.close();
			});
		});
}

/** The question of a real terminal, or `undefined` when no user can answer. */
function processQuestion(): Question | undefined {
	return process.stdin.isTTY && process.stdout.isTTY
		? terminalQuestion(process.stdin, process.stdout)
		: undefined;
}

/**
 * Run one `vaultwire-memory` command and return its exit code (see {@link runCli}). Before it
 * returns, it waits up to 10 seconds each for flush work and for a token refresh that are
 * still running, so the bin follows the same exit contract as a hook wrapper.
 *
 * @param args - Arguments after the program name.
 * @param options - Working directory (default `process.cwd()`), output (default standard
 *   output), runtime factory (default {@link defaultRuntime}, the real user stores), question
 *   (default the terminal, when there is one), and the absolute path of the program bundle for
 *   the commands that the program prints.
 */
export async function main(
	args: readonly string[],
	options: {
		cwd?: string;
		output?: CliOutput;
		runtime?: () => Promise<MemoryRuntime>;
		ask?: Question;
		program?: string;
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
		ask: options.ask ?? processQuestion(),
		program: options.program,
	});
	await settlePendingFlush(10_000);
	await settlePendingRefresh(10_000);
	return code;
}
