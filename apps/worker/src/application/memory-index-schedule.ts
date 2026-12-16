/**
 * Alarm times of the memory indexer (agent-memory spec, "Recall when needed"). New index work
 * runs in about a second, a burst shares one alarm, and a failed provider call waits a minute.
 * This class decides times only. The Vault reads and sets its native alarm.
 * @packageDocumentation
 */

/** Wait before the indexer handles new or remaining work, in milliseconds. */
export const MEMORY_INDEX_DELAY_MS = 1_000;

/**
 * Shortest time between the start of one index batch and an alarm that later index work
 * requests, in milliseconds. So a steady flow of captures does not cause one alarm per capture.
 */
export const MEMORY_INDEX_SPACING_MS = 5_000;

/** Wait after a batch with a failed or late call, a full call ledger or an error. */
export const MEMORY_INDEX_RETRY_MS = 60_000;

/**
 * Result of one index batch. `dueAt` is the earliest Unix millisecond with due work, or `null`
 * without any. A value at or before now means that work is due now. `trouble` is true when a
 * call failed or was late, or when too many calls were `unconfirmed`. Then no batch may run again
 * before {@link MEMORY_INDEX_RETRY_MS}.
 */
export type MemoryIndexBatch = Readonly<{
	dueAt: number | null;
	trouble: boolean;
}>;

/**
 * Times of one Vault instance, in Unix milliseconds. They live in instance memory. A new
 * instance starts without a wait, so after an eviction one batch can run early.
 */
export class MemoryIndexSchedule {
	/** Start of the last batch, or negative infinity before the first one. */
	private lastStart = Number.NEGATIVE_INFINITY;

	/** No batch runs before this time. */
	private notBefore = Number.NEGATIVE_INFINITY;

	/**
	 * Alarm time for index work that opened at `now`: {@link MEMORY_INDEX_DELAY_MS} later, but
	 * not before {@link MEMORY_INDEX_SPACING_MS} after the last batch start, and never before the
	 * end of a retry wait.
	 */
	requestAt(now: number): number {
		return Math.max(
			now + MEMORY_INDEX_DELAY_MS,
			this.lastStart + MEMORY_INDEX_SPACING_MS,
			this.notBefore,
		);
	}

	/**
	 * Ask to start a batch at `now`. Returns `null` and records the start when it may run. Inside a
	 * retry wait it returns the end of the wait, so an alarm for other work skips the indexer and
	 * keeps that time.
	 */
	start(now: number): number | null {
		if (now < this.notBefore) return this.notBefore;
		this.lastStart = now;
		return null;
	}

	/**
	 * Record the result of the batch that ended at `now` and return the next alarm time, or `null`
	 * without due work. After trouble it starts the retry wait. Else due work waits
	 * {@link MEMORY_INDEX_DELAY_MS} at least.
	 */
	finish(now: number, batch: MemoryIndexBatch): number | null {
		if (batch.trouble) {
			this.notBefore = now + MEMORY_INDEX_RETRY_MS;
			return this.notBefore;
		}
		return batch.dueAt === null
			? null
			: Math.max(batch.dueAt, now + MEMORY_INDEX_DELAY_MS);
	}
}
