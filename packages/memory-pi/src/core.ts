/**
 * The production binding of the memory core for the Pi extension.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { processAlive } from "@memory-pi/live";
import type { MemoryCore, Readiness } from "@memory-pi/register";
import {
	automaticRecall,
	createTokenKeeper,
	deliberateRecall,
	enrollCommand,
	flushCommand,
	flushStaged,
	importItem,
	type MemoryRuntime,
	observeTest,
	prepareSession,
	proposeCandidate,
	residentRuntime,
	sessionWrittenAt,
	settlePendingFlush,
	settlePendingRefresh,
	stagedSessionKeys,
	workRecall,
} from "@vaultwire/memory-core";

/**
 * Absolute path of the program bundle `dist/cli.js`, next to the extension bundle
 * `dist/extension.js` that Pi loads.
 */
const PROGRAM_PATH = fileURLToPath(new URL("./cli.js", import.meta.url));

/**
 * One program command for the user: the core command for {@link PROGRAM_PATH}, or the same
 * command with a placeholder folder when the path needs a shell escape, which the core refuses.
 */
function programCommand(
	build: (program: string) => string,
	name: string,
): string {
	try {
		return build(PROGRAM_PATH);
	} catch {
		return `node "<package folder>/dist/cli.js" ${name}`;
	}
}

/** Readiness of each runtime that this process built. */
const readinessOf = new WeakMap<MemoryRuntime, Readiness>();

/** Build a runtime with a kept connection, and the {@link Readiness} of that runtime. */
async function buildRuntime(): Promise<MemoryRuntime> {
	const { runtime, client, warm } = await residentRuntime();
	const keeper = createTokenKeeper(runtime, () => client.close());
	let stopped = false;
	readinessOf.set(runtime, {
		start: (cwd) => {
			// The preparation can end after the shutdown of a short session.
			if (stopped) return;
			keeper.touch(cwd);
			keeper.start();
			void keeper.check();
			void warm(cwd);
		},
		touch: (cwd) => {
			keeper.touch(cwd);
			void keeper.check();
		},
		stop: () => {
			stopped = true;
			keeper.stop();
			client.close();
		},
	});
	return runtime;
}

/** Readiness of a runtime that {@link buildRuntime} did not build. It does nothing. */
const NO_READINESS: Readiness = {
	start: () => {},
	touch: () => {},
	stop: () => {},
};

/**
 * Core functions of `@vaultwire/memory-core`, the production runtime, the monotonic clock of
 * that runtime (`performance.now`), the wall clock, random turn IDs and
 * the program commands of this package. `runtime` builds a new runtime at each
 * call. {@link registerMemoryExtension} keeps the first one that succeeds.
 */
export const defaultCore: MemoryCore = {
	runtime: buildRuntime,
	readiness: (runtime) => readinessOf.get(runtime) ?? NO_READINESS,
	clock: () => performance.now(),
	now: () => Date.now(),
	newTurnId: () => `pi-${randomUUID()}`,
	enrollCommand: programCommand(enrollCommand, "enroll"),
	flushCommand: programCommand(flushCommand, "flush"),
	automaticRecall,
	flushStaged,
	prepareSession,
	proposeCandidate,
	importItem,
	deliberateRecall,
	observeTest,
	workRecall,
	settlePendingFlush,
	settlePendingRefresh,
	stagedSessionKeys,
	sessionWrittenAt,
	pid: process.pid,
	newToken: () => randomUUID(),
	isAlive: processAlive,
};
