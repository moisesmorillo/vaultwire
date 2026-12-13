/**
 * Stop waiting for a read-only core call when the user aborts the run.
 * @packageDocumentation
 */

/**
 * Resolve with `work`, or with `fallback` as soon as `signal` aborts. The core call keeps
 * running in the background inside its own deadline, but Pi does not wait for it. Use it only
 * for calls whose late completion is safe, such as recall. Never use it for `memory_propose`,
 * because a late stage would contradict the refusal that the model received.
 */
export function untilAborted<T>(
	work: Promise<T>,
	signal: AbortSignal | undefined,
	fallback: T,
): Promise<T> {
	if (!signal) return work;
	if (signal.aborted) {
		work.catch(() => {});
		return Promise.resolve(fallback);
	}
	return new Promise<T>((resolve, reject) => {
		/** Resolve with the fallback when the signal aborts. */
		const onAbort = () => resolve(fallback);
		signal.addEventListener("abort", onAbort, { once: true });
		work
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", onAbort));
	});
}
