/**
 * Exit contract of one hook process, apart from the process globals so that a test can check
 * the order. The order is: read the input, handle it, write the output, run the deferred work,
 * wait for the pending flush, then wait for the pending token refresh. The caller exits 0
 * after it.
 * @packageDocumentation
 */
import type { Readable } from "node:stream";

/** Largest hook input that a hook reads, in bytes. A larger input gives no output. */
export const MAX_INPUT_BYTES = 4 * 1024 * 1024;

/**
 * Read `stream` as UTF-8 text. It gives `undefined` and stops the read when the input is
 * larger than `max` bytes.
 */
export async function readLimitedInput(
	stream: Readable,
	max: number = MAX_INPUT_BYTES,
): Promise<string | undefined> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.byteLength;
		if (size > max) return undefined;
		chunks.push(buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Steps of one hook process. */
export interface HookProcessSteps {
	/** Read the hook input, or give `undefined` for an input over the cap. */
	readInput: () => Promise<string | undefined>;
	/** Handle the input and give the hook output, or `undefined` for no output. */
	handle: (input: string) => Promise<object | undefined>;
	/** Write one output line and resolve when the write is complete. */
	write: (text: string) => Promise<void>;
	/** Run the work that the handler deferred until after the output. It never throws. */
	afterWrite: () => Promise<void>;
	/** Wait for the pending core flush. */
	settleFlush: () => Promise<void>;
	/** Wait for the pending core token refresh. */
	settleRefresh: () => Promise<void>;
}

/**
 * Run one hook process in the order of the exit contract. A failure of a read, a handler or a
 * write gives no output, and the deferred work and the settle waits still run. The output
 * comes first, so Codex gets it while the core sends staged entries.
 */
export async function runHookProcess(steps: HookProcessSteps): Promise<void> {
	try {
		const input = await steps.readInput();
		if (input !== undefined) {
			const output = await steps.handle(input);
			if (output !== undefined)
				await steps.write(`${JSON.stringify(output)}\n`);
		}
	} catch {
		// A hook never blocks Codex: every failure ends with no output.
	}
	await steps.afterWrite().catch(() => {});
	await steps.settleFlush();
	await steps.settleRefresh();
}
