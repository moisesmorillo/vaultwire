/**
 * Staged entries of one isolated memory home. A host gives the entries of a turn to a background
 * process and does not wait for it. So each check that reads the vault waits here first.
 * @packageDocumentation
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { IsolatedHome } from "@worker-tooling/memory-measure/enroll";

/**
 * Longest wait for staged entries, in milliseconds. It is longer than the process limit of one
 * detached send (30 seconds).
 */
export const SETTLE_LIMIT_MS = 35_000;

/** Time between two counts, in milliseconds. */
const POLL_MS = 200;

/** Count the staged entries of one isolated home. A file that a flush replaces counts as none. */
export async function stagedEntries(
	home: Pick<IsolatedHome, "memoryHome">,
): Promise<number> {
	const folder = join(home.memoryHome, "state", "staging");
	const names = await readdir(folder).catch(() => []);
	const counts = await Promise.all(
		names
			.filter((name) => name.endsWith(".json"))
			.map(async (name) => {
				try {
					const file = JSON.parse(
						await readFile(join(folder, name), "utf8"),
					) as { entries?: unknown[] };
					return file.entries?.length ?? 0;
				} catch {
					return 0;
				}
			}),
	);
	return counts.reduce((sum, count) => sum + count, 0);
}

/** Wait until `home` has no staged entry, or until `limitMs` pass. Returns the entries left. */
export async function waitForStaged(
	home: Pick<IsolatedHome, "memoryHome">,
	limitMs: number = SETTLE_LIMIT_MS,
): Promise<number> {
	const limit = performance.now() + limitMs;
	let staged = await stagedEntries(home);
	while (staged > 0 && performance.now() < limit) {
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
		staged = await stagedEntries(home);
	}
	return staged;
}
