import {
	MEASUREMENT_HISTORY_LIMITS,
	type MeasurementHour,
	MeasurementHourSchema,
} from "@vaultwire/protocol";
import type {
	MeasurementHistoryStore,
	StoredMeasurementHour,
} from "@worker/application/measurement-history";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Parse the stored text of one hour row. Gives `null` for text that is not a valid hour. */
function parseHour(hourStart: number, value: string): MeasurementHour | null {
	try {
		const parsed = MeasurementHourSchema.safeParse(JSON.parse(value));
		return parsed.success && parsed.data.hour_start === hourStart
			? parsed.data
			: null;
	} catch {
		return null;
	}
}

/**
 * Largest count of hours, and so of rows, that one read statement covers. A row can hold 32
 * client IDs of 2,048 characters, so one statement loads at most about 1.6 MB of row text.
 */
const READ_CHUNK_HOURS = 24;

/** SQLite rows of the hourly measurement history of one Vault: table `measurement_hours`. */
export class SqliteMeasurementHistoryStore implements MeasurementHistoryStore {
	private readonly db;

	/**
	 * Create a synchronous SQLite adapter over the storage of the Durable Object. `chunkHours`
	 * is the count of hours that one read statement covers. Only a test gives another value.
	 *
	 * @throws If `chunkHours` is not a positive whole number.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly chunkHours: number = READ_CHUNK_HOURS,
	) {
		if (!Number.isSafeInteger(chunkHours) || chunkHours < 1)
			throw new Error("Invalid measurement history read chunk");
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Read one row by its key, apply `change` and write the result, in one native transaction:
	 * one row read and one row written. An invalid stored value stays, and `change` does not run.
	 *
	 * @throws If SQLite fails, or `change` gives a value that the hour schema refuses.
	 */
	updateHour(
		hourStart: number,
		change: (current: MeasurementHour | null) => MeasurementHour,
	): void {
		this.db.transaction((tx) => {
			const value = tx.all<{ value: string }>(
				sql`SELECT value FROM measurement_hours WHERE hour_start = ${hourStart}`,
			)[0]?.value;
			const current = value === undefined ? null : parseHour(hourStart, value);
			if (value !== undefined && current === null) return;
			const next = MeasurementHourSchema.parse(change(current));
			if (next.hour_start !== hourStart)
				throw new Error("Measurement hour does not match its row");
			tx.run(
				sql`INSERT INTO measurement_hours (hour_start, value) VALUES (${hourStart}, ${JSON.stringify(next)}) ON CONFLICT(hour_start) DO UPDATE SET value = excluded.value`,
			);
		});
	}

	/**
	 * Read the rows with `from <= hour_start < to` in ascending order and give the result of
	 * `project` for each row. Each statement covers `chunkHours` hours and has that row limit.
	 * The row text and the parsed hour of a chunk are free for collection before the next
	 * statement, so the read keeps only the projected values. It writes nothing.
	 */
	readHours<Kept>(
		from: number,
		to: number,
		project: (row: StoredMeasurementHour) => Kept,
	): Kept[] {
		const step = this.chunkHours * MEASUREMENT_HISTORY_LIMITS.hourMs;
		const kept: Kept[] = [];
		for (let start = from; start < to; start += step) {
			const end = Math.min(start + step, to);
			const rows = this.db.all<{ hour_start: number; value: string }>(
				sql`SELECT hour_start, value FROM measurement_hours WHERE hour_start >= ${start} AND hour_start < ${end} ORDER BY hour_start LIMIT ${this.chunkHours}`,
			);
			for (const row of rows)
				kept.push(
					project({
						hour_start: row.hour_start,
						hour: parseHour(row.hour_start, row.value),
					}),
				);
		}
		return kept;
	}

	/**
	 * Delete at most `limit` rows with `hour_start < cutoff`, oldest first, in one transaction.
	 * Gives `true` when such rows remain.
	 */
	pruneBefore(cutoff: number, limit: number): boolean {
		return this.db.transaction((tx) => {
			tx.run(
				sql`DELETE FROM measurement_hours WHERE hour_start IN (SELECT hour_start FROM measurement_hours WHERE hour_start < ${cutoff} ORDER BY hour_start LIMIT ${limit})`,
			);
			return (
				tx.all(
					sql`SELECT 1 FROM measurement_hours WHERE hour_start < ${cutoff} LIMIT 1`,
				).length > 0
			);
		});
	}
}
