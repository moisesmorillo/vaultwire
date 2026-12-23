/**
 * Optional request features that a Worker named in its recall and import replies. The request schema is
 * strict, so a released Worker refuses a new field. The adapter therefore sends one only after a
 * reply of the same service named it. The knowledge lives in the memory of one process.
 * @packageDocumentation
 */
import type { MemoryRuntime } from "@memory-core/runtime";
import { MEMORY_FEATURE_WORK_RECALL } from "@vaultwire/protocol";

/** Origins of each runtime whose last recall or import reply named the work recall feature. */
const workRecallOrigins = new WeakMap<MemoryRuntime, Set<string>>();

/**
 * Keep the features of the last recall or import reply of `origin`. `header` is the value of
 * `MEMORY_FEATURES_HEADER`, or `null` for a reply without it. Each reply replaces the knowledge of
 * the one before it, so a rollback of the Worker takes effect after one reply.
 */
export function noteFeatures(
	runtime: MemoryRuntime,
	origin: string,
	header: string | null,
): void {
	const origins = workRecallOrigins.get(runtime) ?? new Set<string>();
	workRecallOrigins.set(runtime, origins);
	const names = (header ?? "").split(",").map((name) => name.trim());
	if (names.includes(MEMORY_FEATURE_WORK_RECALL)) origins.add(origin);
	else origins.delete(origin);
}

/** Whether the last recall or import reply of `origin` in this process named the work recall feature. */
export function supportsWorkRecall(
	runtime: MemoryRuntime,
	origin: string,
): boolean {
	return workRecallOrigins.get(runtime)?.has(origin) ?? false;
}
