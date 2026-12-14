/**
 * Cleanup of what the real host programs write outside the temporary folders of the cross-host
 * smoke (`smoke-hosts.ts`): the Claude Code project folder of the smoke repository, and the Codex
 * rollout files of the threads that the smoke started. Each removal is verified. A cleanup step
 * runs in the `finally` block of the smoke, and also when the smoke gets `SIGINT` or `SIGTERM`.
 * @packageDocumentation
 */
import type { EventEmitter } from "node:events";
import { type Dirent, existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";

/** Shape of a Codex thread ID: a UUID. Anything else never selects a file. */
const THREAD_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Thread IDs that one `codex exec --json` run started, from its `thread.started` events. An
 * ID that is not a UUID is dropped.
 */
export function codexThreadIds(events: string): string[] {
	const ids: string[] = [];
	for (const line of events.split("\n")) {
		try {
			const event = JSON.parse(line) as { type?: unknown; thread_id?: unknown };
			if (
				event.type === "thread.started" &&
				typeof event.thread_id === "string" &&
				THREAD_ID.test(event.thread_id)
			)
				ids.push(event.thread_id);
		} catch {
			// Not a JSON event line.
		}
	}
	return ids;
}

/**
 * Rollout files of one smoke Codex run: files that the `after` listing holds and the `before`
 * listing does not, whose name is `rollout-<time>-<thread ID>.jsonl` for a thread that the run
 * started. A new file of another thread, for example a session that the owner runs at the same
 * time, is never selected.
 */
export function selectRunRollouts(listing: {
	before: readonly string[];
	after: readonly string[];
	threadIds: readonly string[];
}): string[] {
	const before = new Set(listing.before);
	return listing.after.filter(
		(path) =>
			!before.has(path) &&
			listing.threadIds.some((id) => {
				const name = basename(path);
				return name.startsWith("rollout-") && name.endsWith(`-${id}.jsonl`);
			}),
	);
}

/**
 * Thread ID of a rollout whose first line is `firstLine`, when it is the `session_meta` of a
 * session whose working folder is `repository`, else `null`. The cleanup uses it for a run that
 * stopped before it printed its thread ID.
 */
export function sessionMetaThread(
	firstLine: string,
	repository: string,
): string | null {
	try {
		const meta = JSON.parse(firstLine) as {
			type?: unknown;
			payload?: { id?: unknown; cwd?: unknown };
		};
		const id = meta.payload?.id;
		return meta.type === "session_meta" &&
			meta.payload?.cwd === repository &&
			typeof id === "string" &&
			THREAD_ID.test(id)
			? id
			: null;
	} catch {
		return null;
	}
}

/** Every file under `directory`, recursively. A missing folder gives no file. */
export async function listFiles(directory: string): Promise<string[]> {
	let entries: Dirent[];
	try {
		entries = await readdir(directory, {
			withFileTypes: true,
			encoding: "utf8",
		});
	} catch {
		return [];
	}
	const files: string[] = [];
	for (const entry of entries) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) files.push(...(await listFiles(path)));
		else if (entry.isFile()) files.push(path);
	}
	return files;
}

/**
 * Remove `path` (a file or a folder) and check that it is gone. Returns `true` when the path is
 * absent afterwards, also when it was absent before. `ports.remove` replaces the removal in a
 * test.
 */
export async function removeVerified(
	path: string,
	ports: { remove?: (path: string) => Promise<void> } = {},
): Promise<boolean> {
	await (
		ports.remove ?? ((target) => rm(target, { recursive: true, force: true }))
	)(path);
	return !existsSync(path);
}

/** One cleanup step: `true` when its target is gone, `false` when it is still there. */
type CleanupStep = () => Promise<boolean>;

/** Result of one {@link CleanupStack.run}. */
export interface CleanupResult {
	/** Steps whose target is gone. */
	removed: number;
	/** Labels of the steps whose target is still there or that threw, in run order. */
	leftovers: string[];
}

/**
 * Cleanup steps of one smoke run. {@link CleanupStack.run} runs every step once, newest first,
 * and goes on after a failed step. A step that throws counts as a leftover.
 */
export class CleanupStack {
	/** Steps that did not run yet, oldest first. */
	private readonly steps: Array<{ label: string; step: CleanupStep }> = [];

	/** Add one step. `label` names the kind of target only, never a path. */
	add(label: string, step: CleanupStep): void {
		this.steps.push({ label, step });
	}

	/** Run in progress, or `null`. */
	private running: Promise<CleanupResult> | null = null;

	/**
	 * Run and drop every step, newest first. A call during a run gets the result of that run, so
	 * the `finally` block and a signal never run a step twice or exit in the middle of a step. A
	 * later call runs only the steps added since.
	 */
	run(): Promise<CleanupResult> {
		this.running ??= this.runSteps().finally(() => {
			this.running = null;
		});
		return this.running;
	}

	/** Run and drop every step, newest first. A step that throws counts as a leftover. */
	private async runSteps(): Promise<CleanupResult> {
		const result: CleanupResult = { removed: 0, leftovers: [] };
		for (let next = this.steps.pop(); next; next = this.steps.pop()) {
			try {
				if (await next.step()) result.removed += 1;
				else result.leftovers.push(next.label);
			} catch {
				result.leftovers.push(next.label);
			}
		}
		return result;
	}
}

/** Process events that {@link installSignalCleanup} needs: `process` or a test emitter. */
type SignalSource = Pick<EventEmitter, "once" | "listeners" | "removeListener">;

/** One listener as `listeners` gives it. */
type AnyListener = ReturnType<EventEmitter["listeners"]>[number];

/**
 * On the first `SIGINT` or `SIGTERM`, await `stop` (it stops the running host programs and the
 * local Worker), run `stack` and then call `exit`: with `130` for `SIGINT`, `143` for `SIGTERM`,
 * or `1` when the cleanup left something behind. It reports the leftover count on standard
 * error, without a path.
 *
 * Returns `claim`, which removes every other listener of the two signals. A library that exits
 * in its own signal listener (Miniflare does) would otherwise stop the process before the
 * cleanup runs. Call `claim` after such a library adds its listeners, and stop that library in
 * `stop`.
 */
export function installSignalCleanup(
	stack: CleanupStack,
	source: SignalSource,
	exit: (code: number) => void,
	stop: () => Promise<void> = async () => {},
): () => void {
	let started = false;
	const own = new Set<AnyListener>();
	for (const [signal, code] of [
		["SIGINT", 130],
		["SIGTERM", 143],
	] as const) {
		/** Run the cleanup once, then exit with the code of `signal`. */
		const listener = () => {
			if (started) return;
			started = true;
			void stop()
				.catch(() => {})
				.then(() => stack.run())
				.then((result) => {
					if (result.leftovers.length > 0)
						process.stderr.write(
							`[smoke] cleanup after ${signal} left ${result.leftovers.length} item(s): ${result.leftovers.join(", ")}\n`,
						);
					exit(result.leftovers.length > 0 ? 1 : code);
				});
		};
		own.add(listener);
		source.once(signal, listener);
	}
	return () => {
		for (const signal of ["SIGINT", "SIGTERM"] as const)
			for (const listener of source.listeners(signal))
				if (!own.has(listener) && !own.has(unwrapOnce(listener)))
					source.removeListener(
						signal,
						listener as (...args: unknown[]) => void,
					);
	};
}

/** The listener that a `once` wrapper of Node.js events holds, or `listener` itself. */
function unwrapOnce(listener: AnyListener): AnyListener {
	return (listener as { listener?: AnyListener }).listener ?? listener;
}
