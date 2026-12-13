/**
 * The production binding of the memory core for the Pi extension.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { MemoryCore } from "@memory-pi/register";
import {
	automaticRecall,
	defaultRuntime,
	deliberateRecall,
	flushStaged,
	observeTest,
	proposeCandidate,
	settlePendingFlush,
	settlePendingRefresh,
} from "@vaultwire/memory-core";

/**
 * Core functions of `@vaultwire/memory-core`, the production runtime, the monotonic clock of
 * that runtime (`performance.now`), the wall clock and random turn IDs. `runtime` builds a new runtime at each
 * call. {@link registerMemoryExtension} keeps the first one that succeeds.
 */
export const defaultCore: MemoryCore = {
	runtime: () => defaultRuntime(),
	clock: () => performance.now(),
	now: () => Date.now(),
	newTurnId: () => `pi-${randomUUID()}`,
	automaticRecall,
	flushStaged,
	proposeCandidate,
	deliberateRecall,
	observeTest,
	settlePendingFlush,
	settlePendingRefresh,
};
