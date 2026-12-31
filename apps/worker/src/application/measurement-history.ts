/**
 * Hourly measurement history: one bounded value for each UTC hour, kept for 30 days. It records
 * the same observations as the daily aggregate of `measurements.ts`, and it changes nothing of
 * that aggregate.
 * @packageDocumentation
 */
import type {
	FeedPreparationObservation,
	MeasurementHistoryHour,
	MeasurementHistoryRangeRequest,
	MeasurementHistoryResponse,
	MeasurementHour,
	RequestObservation,
} from "@vaultwire/protocol";
import {
	MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS,
	MEASUREMENT_HISTORY_LIMITS,
	MeasurementHistoryRangeSchema,
	MeasurementHistoryResponseSchema,
} from "@vaultwire/protocol";

/** Largest count of hour rows that one prune call deletes. A day adds 24 rows. */
export const MEASUREMENT_HISTORY_PRUNE_BATCH = 64;

/** One stored hour row. `hour` is `null` when the stored value is not a valid hour. */
export interface StoredMeasurementHour {
	/** Start of the UTC hour, in Unix milliseconds. It is the key of the row. */
	hour_start: number;
	/** Validated value of the row, or `null` for a value that the schema refuses. */
	hour: MeasurementHour | null;
}

/** Persistence boundary of the hour rows. */
export interface MeasurementHistoryStore {
	/**
	 * Read the row of `hourStart`, apply `change` and write the result, in one transaction.
	 * `change` gets `null` when the row is absent. When the stored value is not valid, the store
	 * does not call `change` and leaves the row as it is. The store validates the result of
	 * `change` before the write, and throws for a value that the hour schema refuses.
	 */
	updateHour(
		hourStart: number,
		change: (current: MeasurementHour | null) => MeasurementHour,
	): void;
	/**
	 * Read the rows with `from <= hour_start < to` in ascending order and give the result of
	 * `project` for each row. The store reads a bounded count of rows for each statement and
	 * keeps only the projected values, so `project` decides how much of a row stays in memory.
	 * It writes nothing.
	 */
	readHours<Kept>(
		from: number,
		to: number,
		project: (row: StoredMeasurementHour) => Kept,
	): Kept[];
	/**
	 * Delete at most `limit` rows with `hour_start < cutoff`, oldest first. Gives `true` when
	 * such rows remain after the call.
	 */
	pruneBefore(cutoff: number, limit: number): boolean;
}

/** Record observations by hour, read a range of hours and prune the old hours. */
export interface MeasurementHistoryGateway {
	/** Count one authenticated request in the hour of its time. */
	recordRequest(observation: RequestObservation): void;
	/** Count one successful feed preparation in the hour of its time. */
	recordFeedPreparation(observation: FeedPreparationObservation): void;
	/**
	 * Read the hours of a range. An hour without a row is absent from the answer.
	 *
	 * @throws If the range is not a valid {@link MeasurementHistoryRangeSchema} value, or the
	 * store fails.
	 */
	read(range: MeasurementHistoryRangeRequest): MeasurementHistoryResponse;
	/**
	 * Delete one bounded batch of hours older than the retention at `now`, in Unix milliseconds.
	 * Gives `true` when older hours remain.
	 */
	prune(now: number): boolean;
}

/** Return the start of the UTC hour that holds the Unix millisecond time `at`. */
function utcHourStart(at: number): number {
	return at - (at % MEASUREMENT_HISTORY_LIMITS.hourMs);
}

/** Return the start of the oldest hour that the history keeps and answers at `now`. */
function retainedFrom(now: number): number {
	return Math.max(
		0,
		utcHourStart(now) -
			MEASUREMENT_HISTORY_LIMITS.retentionHours *
				MEASUREMENT_HISTORY_LIMITS.hourMs,
	);
}

/** Build the value of an hour that has no observation yet. */
function emptyHour(hourStart: number): MeasurementHour {
	return {
		version: 1,
		hour_start: hourStart,
		requests_rest: 0,
		requests_mcp: 0,
		clients: [],
		other_requests_rest: 0,
		other_requests_mcp: 0,
		feed_sample_count: 0,
		feed_max_ms: null,
		feed_bucket_counts: MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.map(
			() => 0,
		).concat(0),
	};
}

/**
 * Add one request to an hour. A client that the hour names, or that fits under the client bound,
 * counts under its name. Each other client counts in the `other` counts, so the hour totals stay
 * exact.
 */
function addRequestToHour(
	hour: MeasurementHour,
	observation: RequestObservation,
): MeasurementHour {
	const rest = observation.protocol === "rest" ? 1 : 0;
	const mcp = 1 - rest;
	const next = {
		...hour,
		requests_rest: hour.requests_rest + rest,
		requests_mcp: hour.requests_mcp + mcp,
	};
	const index = hour.clients.findIndex(
		(client) => client.client_id === observation.client_id,
	);
	if (
		index < 0 &&
		hour.clients.length >= MEASUREMENT_HISTORY_LIMITS.clientsPerHour
	) {
		next.other_requests_rest += rest;
		next.other_requests_mcp += mcp;
		return next;
	}
	const known = hour.clients[index] ?? {
		client_id: observation.client_id,
		requests_rest: 0,
		requests_mcp: 0,
	};
	const counted = {
		...known,
		requests_rest: known.requests_rest + rest,
		requests_mcp: known.requests_mcp + mcp,
	};
	next.clients =
		index < 0
			? [...hour.clients, counted]
			: hour.clients.map((client, position) =>
					position === index ? counted : client,
				);
	return next;
}

/** Return the index of the latency bucket of a duration in milliseconds. */
function latencyBucket(durationMs: number): number {
	const index = MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.findIndex(
		(bound) => durationMs <= bound,
	);
	return index < 0 ? MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.length : index;
}

/** Add one feed preparation sample to the bucket counts and the maximum of an hour. */
function addFeedSampleToHour(
	hour: MeasurementHour,
	observation: FeedPreparationObservation,
): MeasurementHour {
	const bucket = latencyBucket(observation.duration_ms);
	return {
		...hour,
		feed_sample_count: hour.feed_sample_count + 1,
		feed_max_ms: Math.max(hour.feed_max_ms ?? 0, observation.duration_ms),
		feed_bucket_counts: hour.feed_bucket_counts.map((count, index) =>
			index === bucket ? count + 1 : count,
		),
	};
}

/**
 * Return a value that the nearest-rank 95th percentile of an hour does not exceed. It is the
 * upper bound of the bucket of that sample, or the hour maximum when that is smaller. Gives
 * `null` for an hour without a sample. Also gives `null` when that sample is in the last bucket:
 * it has no upper bound, and the maximum can be far above the percentile.
 */
function p95UpperBound(hour: MeasurementHour): number | null {
	if (hour.feed_max_ms === null) return null;
	const rank = Math.ceil(0.95 * hour.feed_sample_count);
	let seen = 0;
	for (const [index, count] of hour.feed_bucket_counts.entries()) {
		seen += count;
		if (seen >= rank) {
			const bound = MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS[index];
			return bound === undefined ? null : Math.min(bound, hour.feed_max_ms);
		}
	}
	return null;
}

/** Convert one stored row into its answer hour. An invalid row becomes an unknown hour. */
function answerHour(
	row: StoredMeasurementHour,
	includeClients: boolean,
): MeasurementHistoryHour {
	const { hour } = row;
	if (hour === null)
		return {
			hour_start: row.hour_start,
			status: "unknown",
			reason: "invalid_state",
		};
	return {
		hour_start: hour.hour_start,
		status: "observed",
		requests_rest: hour.requests_rest,
		requests_mcp: hour.requests_mcp,
		feed_latency: {
			unit: "milliseconds",
			sample_count: hour.feed_sample_count,
			max: hour.feed_max_ms,
			p95_upper_bound: p95UpperBound(hour),
			bucket_counts: hour.feed_bucket_counts,
		},
		...(includeClients
			? {
					clients: hour.clients,
					other_clients: {
						requests_rest: hour.other_requests_rest,
						requests_mcp: hour.other_requests_mcp,
					},
				}
			: {}),
	};
}

/**
 * Build the hourly history over a store of hour rows. `now` gives the current Unix millisecond
 * time. A record call makes one `updateHour` call. It drops an observation whose hour is older
 * than the retention, or more than one hour after the current hour.
 */
export function createMeasurementHistory(
	store: MeasurementHistoryStore,
	now: () => number = Date.now,
): MeasurementHistoryGateway {
	/** Apply one change to the hour of `observedAt` when the history accepts that hour. */
	const record = (
		observedAt: number,
		change: (hour: MeasurementHour) => MeasurementHour,
	): void => {
		const at = now();
		const hourStart = utcHourStart(observedAt);
		if (
			hourStart < retainedFrom(at) ||
			hourStart > utcHourStart(at) + MEASUREMENT_HISTORY_LIMITS.hourMs
		)
			return;
		store.updateHour(hourStart, (current) =>
			change(current ?? emptyHour(hourStart)),
		);
	};
	return {
		/** Count the request in its hour, under its client or in the `other` counts. */
		recordRequest(observation) {
			record(observation.observed_at, (hour) =>
				addRequestToHour(hour, observation),
			);
		},
		/** Count the sample in the latency buckets of its hour. */
		recordFeedPreparation(observation) {
			record(observation.observed_at, (hour) =>
				addFeedSampleToHour(hour, observation),
			);
		},
		/** Read the kept hours of the range and hide each hour older than the retention. */
		read(input) {
			const range = MeasurementHistoryRangeSchema.parse(input);
			const oldest = retainedFrom(now());
			// The projection drops the client data of each row at once for a read without clients.
			const hours =
				range.to <= oldest
					? []
					: store.readHours(Math.max(range.from, oldest), range.to, (row) =>
							answerHour(row, range.include_clients),
						);
			return MeasurementHistoryResponseSchema.parse({
				from: range.from,
				to: range.to,
				hour_ms: MEASUREMENT_HISTORY_LIMITS.hourMs,
				retention_hours: MEASUREMENT_HISTORY_LIMITS.retentionHours,
				retained_from: oldest,
				client_limit: MEASUREMENT_HISTORY_LIMITS.clientsPerHour,
				client_range_hours: MEASUREMENT_HISTORY_LIMITS.clientRangeHours,
				latency_bucket_upper_bounds_ms: [
					...MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS,
				],
				hours,
			});
		},
		/** Delete one batch of the hours that no read answers any more. */
		prune(at) {
			return store.pruneBefore(
				retainedFrom(at),
				MEASUREMENT_HISTORY_PRUNE_BATCH,
			);
		},
	};
}
