import { ClientIdSchema, OwnerSubjectSchema } from "@protocol/schemas/auth";
import * as z from "zod";

/** Canonical daily retention bounds shared by measurement schemas and services. */
export const MEASUREMENT_LIMITS = {
	clients: 128,
	latencySamples: 2_048,
} as const;

/** Unix millisecond timestamp used for measurement windows and samples. */
const TimestampSchema = z.number().int().nonnegative().safe();
/** Nonnegative safe count or duration used by measurement contracts. */
const CountSchema = z.number().int().nonnegative().safe();
/**
 * Route family that acquired a REST or MCP read lease, reported only in owner measurements.
 * `mcp` labels MCP tool reads; `other` labels acquisitions without a route, such as test fixtures.
 */
export const ReadSlotRouteSchema = z.enum([
	"vault",
	"manifest",
	"changes",
	"history",
	"search",
	"files",
	"mcp",
	"other",
]);
/** Verified request observation recorded at the resource-router boundary. */
export const RequestObservationSchema = z
	.object({
		client_id: ClientIdSchema,
		protocol: z.enum(["rest", "mcp"]),
		feed_request: z.boolean(),
		observed_at: TimestampSchema,
	})
	.strict()
	.superRefine((observation, ctx) => {
		if (observation.protocol === "mcp" && observation.feed_request)
			ctx.addIssue({
				code: "custom",
				path: ["feed_request"],
				message: "only REST changes requests supply feed samples",
			});
	});

/** Successful feed response preparation sample. Duration excludes lazy body and network work. */
export const FeedPreparationObservationSchema = z
	.object({
		client_id: ClientIdSchema,
		observed_at: TimestampSchema,
		duration_ms: CountSchema,
	})
	.strict();

/** Per-client counters and cadence. Reordered inputs keep the latest time and make interval bounds unknown for the day. */
export const MeasurementClientAggregateSchema = z
	.object({
		client_id: ClientIdSchema,
		requests_rest: CountSchema,
		requests_mcp: CountSchema,
		last_feed_request_at: TimestampSchema.nullable(),
		minimum_poll_interval_ms: CountSchema.nullable(),
		maximum_poll_interval_ms: CountSchema.nullable(),
		poll_cadence_incomplete: z.boolean(),
	})
	.strict();

/** Durable field shape before cross-field invariant validation. */
const MeasurementAggregateFieldsSchema = z
	.object({
		version: z.literal(1),
		day_start: TimestampSchema,
		day_end: TimestampSchema,
		observed_from: TimestampSchema,
		observed_through: TimestampSchema,
		request_observed_from: TimestampSchema.nullable(),
		request_observed_through: TimestampSchema.nullable(),
		coverage_incomplete: z.boolean(),
		requests_rest: CountSchema,
		requests_mcp: CountSchema,
		clients: z
			.array(MeasurementClientAggregateSchema)
			.max(MEASUREMENT_LIMITS.clients),
		latency_total_samples: CountSchema,
		latency_samples: z
			.array(
				z
					.object({ observed_at: TimestampSchema, duration_ms: CountSchema })
					.strict(),
			)
			.max(MEASUREMENT_LIMITS.latencySamples),
	})
	.strict();

/** Validated field values before daily aggregate cross-field checks. */
type MeasurementAggregateFields = z.infer<
	typeof MeasurementAggregateFieldsSchema
>;

/** Validate one durable daily aggregate's bounds, ordering, and internally consistent totals. */
function validateMeasurementAggregate(
	aggregate: MeasurementAggregateFields,
	ctx: z.RefinementCtx,
): void {
	const date = new Date(aggregate.day_start);
	const utcMidnight = Date.UTC(
		date.getUTCFullYear(),
		date.getUTCMonth(),
		date.getUTCDate(),
	);
	if (
		aggregate.day_start !== utcMidnight ||
		aggregate.day_end !== aggregate.day_start + 86_400_000 ||
		aggregate.observed_from < aggregate.day_start ||
		aggregate.observed_from > aggregate.observed_through ||
		aggregate.observed_through >= aggregate.day_end ||
		(aggregate.request_observed_from === null) !==
			(aggregate.request_observed_through === null) ||
		(aggregate.request_observed_from !== null &&
			aggregate.request_observed_through !== null &&
			(aggregate.request_observed_from < aggregate.observed_from ||
				aggregate.request_observed_from > aggregate.request_observed_through ||
				aggregate.request_observed_through > aggregate.observed_through))
	)
		ctx.addIssue({
			code: "custom",
			path: ["day_start"],
			message: "measurement window must match one UTC day",
		});
	if (aggregate.latency_total_samples < aggregate.latency_samples.length)
		ctx.addIssue({
			code: "custom",
			path: ["latency_total_samples"],
			message: "total sample count cannot be lower than retained samples",
		});
	let previousSampleAt = aggregate.day_start - 1;
	for (const sample of aggregate.latency_samples) {
		if (
			sample.observed_at < previousSampleAt ||
			sample.observed_at < aggregate.observed_from ||
			sample.observed_at > aggregate.observed_through
		)
			ctx.addIssue({
				code: "custom",
				path: ["latency_samples"],
				message: "retained samples must be ordered inside the observed window",
			});
		previousSampleAt = sample.observed_at;
	}
	const clientIds = new Set<string>();
	let clientRestCount = 0;
	let clientMcpCount = 0;
	for (const client of aggregate.clients) {
		if (clientIds.has(client.client_id))
			ctx.addIssue({
				code: "custom",
				path: ["clients"],
				message: "client identifiers must be unique",
			});
		clientIds.add(client.client_id);
		clientRestCount += client.requests_rest;
		clientMcpCount += client.requests_mcp;
		if (
			(client.minimum_poll_interval_ms === null) !==
				(client.maximum_poll_interval_ms === null) ||
			(client.minimum_poll_interval_ms !== null &&
				client.maximum_poll_interval_ms !== null &&
				client.minimum_poll_interval_ms > client.maximum_poll_interval_ms) ||
			(client.poll_cadence_incomplete &&
				(client.last_feed_request_at === null ||
					client.minimum_poll_interval_ms !== null ||
					client.maximum_poll_interval_ms !== null)) ||
			(client.last_feed_request_at === null &&
				client.minimum_poll_interval_ms !== null) ||
			(client.last_feed_request_at !== null &&
				(aggregate.request_observed_from === null ||
					aggregate.request_observed_through === null ||
					client.last_feed_request_at < aggregate.request_observed_from ||
					client.last_feed_request_at > aggregate.request_observed_through))
		)
			ctx.addIssue({
				code: "custom",
				path: ["clients"],
				message: "client cadence must be internally consistent and in-window",
			});
	}
	const requestCount = aggregate.requests_rest + aggregate.requests_mcp;
	if (
		(requestCount === 0) !== (aggregate.request_observed_through === null) ||
		clientRestCount > aggregate.requests_rest ||
		clientMcpCount > aggregate.requests_mcp ||
		(!aggregate.coverage_incomplete &&
			(clientRestCount !== aggregate.requests_rest ||
				clientMcpCount !== aggregate.requests_mcp))
	)
		ctx.addIssue({
			code: "custom",
			path: ["clients"],
			message:
				"client totals must match complete coverage or remain below totals",
		});
}

/** Versioned bounded daily aggregate persisted as one value in the SQLite meta table. */
export const MeasurementAggregateSchema =
	MeasurementAggregateFieldsSchema.superRefine(validateMeasurementAggregate);

/** Owner subject supplied to the Vault RPC for a configured-owner check. */
export const OwnerMeasurementsRequestSchema = z
	.object({ owner_subject: OwnerSubjectSchema })
	.strict();

/** A measurement value distinguishes known zero from unavailable observation. */
const ValueObservationSchema = z.discriminatedUnion("status", [
	z.object({ status: z.literal("observed"), value: CountSchema }).strict(),
	z
		.object({
			status: z.literal("unknown"),
			reason: z.enum(["not_observed", "invalid_state", "storage_error"]),
		})
		.strict(),
]);

/** Owner-only daily observations plus optional responding Worker isolate capacity. */
export const MeasurementResponseSchema = z
	.object({
		status: z.enum(["observed", "unknown"]),
		coverage: z.enum(["partial", "complete", "unknown"]),
		day_start: TimestampSchema.nullable(),
		day_end: TimestampSchema.nullable(),
		observed_from: TimestampSchema.nullable(),
		observed_through: TimestampSchema.nullable(),
		requests: z
			.object({
				status: z.enum(["observed", "unknown"]),
				count: CountSchema.nullable(),
				observed_from: TimestampSchema.nullable(),
				observed_through: TimestampSchema.nullable(),
				rest_count: CountSchema.nullable(),
				mcp_count: CountSchema.nullable(),
				stale: z.boolean(),
				clients: z
					.array(MeasurementClientAggregateSchema)
					.max(MEASUREMENT_LIMITS.clients),
			})
			.strict(),
		feed_latency: z
			.object({
				status: z.enum(["observed", "unknown"]),
				unit: z.literal("milliseconds"),
				sample_count: CountSchema,
				total_sample_count: CountSchema,
				p95: CountSchema.nullable(),
				first_sample_at: TimestampSchema.nullable().optional(),
				last_sample_at: TimestampSchema.nullable().optional(),
				stale: z.boolean(),
			})
			.strict(),
		storage: z
			.object({
				database_bytes: ValueObservationSchema,
				referenced_blob_bytes: ValueObservationSchema,
				/**
				 * Byte limit of the database in the capacity policy of the service. A response of
				 * an older service does not have it. The referenced blobs have no limit.
				 */
				database_limit_bytes: CountSchema.optional(),
			})
			.strict(),
		/** Process-local counters for the Worker that served this owner request. */
		worker_isolate: z
			.object({
				isolate_id: z.string().min(1).max(128),
				active_slots: CountSchema,
				available_slots: CountSchema,
				limit: CountSchema,
				expired_count: CountSchema,
				deadline_ms: CountSchema,
				/** REST and MCP leases whose unsettled work had its byte reservations released at the reclaim deadline. */
				reclaimed_unsettled_count: CountSchema.optional(),
				/** Grace after the hold deadline before unsettled bytes are reclaimed, in milliseconds. */
				reclaim_grace_ms: CountSchema.optional(),
				/** REST leases not yet completed or reclaimed, including leases past their hold deadline. */
				held_rest_slots: CountSchema.optional(),
				/** MCP leases not yet completed or reclaimed, including leases past their hold deadline. */
				held_mcp_slots: CountSchema.optional(),
				/** Bytes reserved in the REST read pool of this isolate. */
				rest_read_bytes: CountSchema.optional(),
				/** Bytes reserved in the shared MCP and REST body pool of this isolate. */
				shared_bytes: CountSchema.optional(),
				/** Oldest held REST lease, or null when no REST lease is held. */
				oldest_rest_lease: z
					.object({
						/** Route family of the lease; only REST families appear here, never `mcp`. */
						route: ReadSlotRouteSchema,
						/** Lease age at observation, in milliseconds. */
						age_ms: CountSchema,
					})
					.strict()
					.nullable()
					.optional(),
			})
			.strict()
			.optional(),
	})
	.strict();

/**
 * Bounds of the hourly measurement history. `hourMs` is the length of one UTC hour.
 * `retentionHours` is 30 days: the server keeps, and a read answers, only the hours that start
 * at most this many hours before the current hour. `clientsPerHour` is the largest count of
 * clients that one hour names. The requests of each later client go into the `other` counts of
 * that hour. `clientRangeHours` is 7 days: the longest range of one read that asks for the
 * counts of each client, because a client ID can be long and that bounds the answer size.
 */
export const MEASUREMENT_HISTORY_LIMITS = {
	hourMs: 3_600_000,
	retentionHours: 720,
	clientsPerHour: 32,
	clientRangeHours: 168,
} as const;

/**
 * Inclusive upper bounds, in milliseconds, of the latency buckets of one hour, in ascending
 * order. Bucket `i` counts the samples at most bound `i` and above bound `i - 1`. One more
 * bucket follows the last bound and counts each longer sample.
 */
export const MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS = [
	5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 30_000,
] as const;

/** Count of latency buckets of one hour: one for each bound and one above the last bound. */
const HISTORY_BUCKET_COUNT = MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.length + 1;

/** REST and MCP request counts of one client in one UTC hour. */
export const MeasurementHourClientSchema = z
	.object({
		client_id: ClientIdSchema,
		requests_rest: CountSchema,
		requests_mcp: CountSchema,
	})
	.strict();

/** Sample counts of the latency buckets of one hour, in the order of the bounds. */
const HistoryBucketCountsSchema = z
	.array(CountSchema)
	.length(HISTORY_BUCKET_COUNT);

/** Durable field shape of one hour before the cross-field checks. */
const MeasurementHourFieldsSchema = z
	.object({
		version: z.literal(1),
		/** Start of the UTC hour, in Unix milliseconds. */
		hour_start: TimestampSchema,
		requests_rest: CountSchema,
		requests_mcp: CountSchema,
		clients: z
			.array(MeasurementHourClientSchema)
			.max(MEASUREMENT_HISTORY_LIMITS.clientsPerHour),
		/** REST requests of the clients that came after the client bound was full. */
		other_requests_rest: CountSchema,
		/** MCP requests of the clients that came after the client bound was full. */
		other_requests_mcp: CountSchema,
		feed_sample_count: CountSchema,
		/** Longest feed preparation of the hour in milliseconds. `null` without a sample. */
		feed_max_ms: CountSchema.nullable(),
		feed_bucket_counts: HistoryBucketCountsSchema,
	})
	.strict();

/** Validated field values of one hour before the cross-field checks. */
type MeasurementHourFields = z.infer<typeof MeasurementHourFieldsSchema>;

/**
 * Add an issue when the start, the client counts or the bucket counts of an hour disagree. It
 * also refuses an hour without an observation, and a maximum outside the highest bucket that has
 * a sample, because the longest sample is in that bucket.
 */
function validateMeasurementHour(
	hour: MeasurementHourFields,
	ctx: z.RefinementCtx,
): void {
	if (hour.hour_start % MEASUREMENT_HISTORY_LIMITS.hourMs !== 0)
		ctx.addIssue({
			code: "custom",
			path: ["hour_start"],
			message: "an hour must start at a whole UTC hour",
		});
	const clientIds = new Set(hour.clients.map((client) => client.client_id));
	let rest = hour.other_requests_rest;
	let mcp = hour.other_requests_mcp;
	for (const client of hour.clients) {
		rest += client.requests_rest;
		mcp += client.requests_mcp;
	}
	if (
		clientIds.size !== hour.clients.length ||
		rest !== hour.requests_rest ||
		mcp !== hour.requests_mcp
	)
		ctx.addIssue({
			code: "custom",
			path: ["clients"],
			message: "client counts must be unique and add up to the hour counts",
		});
	if (hour.requests_rest + hour.requests_mcp + hour.feed_sample_count === 0)
		ctx.addIssue({
			code: "custom",
			path: ["requests_rest"],
			message: "an hour must hold one observation or more",
		});
	let samples = 0;
	let highest = -1;
	for (const [index, count] of hour.feed_bucket_counts.entries()) {
		samples += count;
		if (count > 0) highest = index;
	}
	const above = MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS[highest - 1] ?? -1;
	const atMost =
		MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS[highest] ?? Number.MAX_SAFE_INTEGER;
	if (
		samples !== hour.feed_sample_count ||
		(hour.feed_max_ms === null) !== (hour.feed_sample_count === 0) ||
		(hour.feed_max_ms !== null &&
			(hour.feed_max_ms <= above || hour.feed_max_ms > atMost))
	)
		ctx.addIssue({
			code: "custom",
			path: ["feed_bucket_counts"],
			message: "bucket counts and the maximum must agree with the samples",
		});
}

/**
 * One UTC hour of observations, stored as one row of the `measurement_hours` table. The request
 * counts of the named clients plus the `other` counts equal the hour counts. The bucket counts
 * add up to the sample count, and the maximum is in the highest bucket that has a sample. An
 * hour holds one observation or more. The schema refuses each other value, so a read reports
 * such a row as unknown.
 */
export const MeasurementHourSchema = MeasurementHourFieldsSchema.superRefine(
	validateMeasurementHour,
);

/** Field shape of a history range before the range checks. */
const MeasurementHistoryRangeFields = {
	/** Start of the first hour of the range, in Unix milliseconds. */
	from: TimestampSchema,
	/** End of the range, in Unix milliseconds. The hour that starts here is not in the range. */
	to: TimestampSchema,
	/** `true` to get the counts of each client of each hour. */
	include_clients: z.boolean(),
} as const;

/**
 * Add an issue when a range is empty, reversed, inside an hour or too long. The longest range is
 * the retention, or `clientRangeHours` when the read asks for the counts of each client.
 */
function validateHistoryRange(
	range: { from: number; to: number; include_clients: boolean },
	ctx: z.RefinementCtx,
): void {
	const { hourMs, retentionHours, clientRangeHours } =
		MEASUREMENT_HISTORY_LIMITS;
	const longest = range.include_clients ? clientRangeHours : retentionHours;
	if (
		range.from % hourMs !== 0 ||
		range.to % hourMs !== 0 ||
		range.from >= range.to ||
		range.to - range.from > longest * hourMs
	)
		ctx.addIssue({
			code: "custom",
			path: ["from"],
			message:
				"a range must hold whole UTC hours: 1 through 720, or 1 through 168 with clients",
		});
}

/**
 * Range of one history read, as the application gets it: `from` inclusive and `to` exclusive,
 * both at a whole UTC hour, with 1 through 720 hours between them. With `include_clients`, the
 * range holds at most 168 hours.
 */
export const MeasurementHistoryRangeSchema = z
	.object(MeasurementHistoryRangeFields)
	.strict()
	.superRefine(validateHistoryRange);

/** Owner subject and range supplied to the Vault RPC of the history read. */
export const OwnerMeasurementHistoryRequestSchema = z
	.object({
		owner_subject: OwnerSubjectSchema,
		...MeasurementHistoryRangeFields,
	})
	.strict()
	.superRefine(validateHistoryRange);

/** A Unix millisecond time in decimal digits, without a sign, a space or a leading zero. */
const HistoryTimeSchema = z
	.string()
	.regex(/^(?:0|[1-9]\d{0,14})$/)
	.transform(Number);

/**
 * Query of `GET /owner/api/v1/measurements/history`. Each value is a decoded string. The result
 * is a {@link MeasurementHistoryRangeSchema} value. `clients=1` asks for the counts of each
 * client. An absent `clients`, or `clients=0`, leaves them out. An unknown name is refused.
 */
export const OwnerMeasurementHistoryQuerySchema = z
	.object({
		from: HistoryTimeSchema,
		to: HistoryTimeSchema,
		clients: z.enum(["0", "1"]).optional(),
	})
	.strict()
	.transform(({ from, to, clients }) => ({
		from,
		to,
		include_clients: clients === "1",
	}))
	.pipe(MeasurementHistoryRangeSchema);

/** One hour that the server observed. An hour without an observation has no entry. */
const MeasurementHistoryObservedHourSchema = z
	.object({
		hour_start: TimestampSchema,
		status: z.literal("observed"),
		requests_rest: CountSchema,
		requests_mcp: CountSchema,
		feed_latency: z
			.object({
				unit: z.literal("milliseconds"),
				/** Count of successful feed preparations. Zero is an observed zero. */
				sample_count: CountSchema,
				/** Longest sample. `null` without a sample. */
				max: CountSchema.nullable(),
				/**
				 * A value that the nearest-rank 95th percentile of the hour does not exceed: the
				 * upper bound of its bucket, or the maximum when that is smaller. `null` without
				 * a sample. Also `null` when that percentile is in the last bucket, which has no
				 * upper bound. Then only `max` bounds it.
				 */
				p95_upper_bound: CountSchema.nullable(),
				bucket_counts: HistoryBucketCountsSchema,
			})
			.strict(),
		/** Counts of each named client. Present only when the read asked for clients. */
		clients: z
			.array(MeasurementHourClientSchema)
			.max(MEASUREMENT_HISTORY_LIMITS.clientsPerHour)
			.optional(),
		/** Counts of the clients past the client bound. Present only with `clients`. */
		other_clients: z
			.object({ requests_rest: CountSchema, requests_mcp: CountSchema })
			.strict()
			.optional(),
	})
	.strict();

/** One hour whose stored row is not valid. Its counts are unknown, not zero. */
const MeasurementHistoryUnknownHourSchema = z
	.object({
		hour_start: TimestampSchema,
		status: z.literal("unknown"),
		reason: z.literal("invalid_state"),
	})
	.strict();

/** One hour of the history answer: observed counts, or an explicit unknown state. */
export const MeasurementHistoryHourSchema = z.discriminatedUnion("status", [
	MeasurementHistoryObservedHourSchema,
	MeasurementHistoryUnknownHourSchema,
]);

/**
 * Owner-only answer of one history read. `hours` is in ascending order and holds only the hours
 * of the range that have a stored row and that start at or after `retained_from`. An absent hour
 * means that the server observed nothing in it, or no longer keeps it. It never means zero.
 */
export const MeasurementHistoryResponseSchema = z
	.object({
		from: TimestampSchema,
		to: TimestampSchema,
		hour_ms: z.literal(MEASUREMENT_HISTORY_LIMITS.hourMs),
		retention_hours: z.literal(MEASUREMENT_HISTORY_LIMITS.retentionHours),
		/** Start of the oldest hour that the server answers at the time of this read. */
		retained_from: TimestampSchema,
		client_limit: z.literal(MEASUREMENT_HISTORY_LIMITS.clientsPerHour),
		/** Longest range, in hours, of a read that asks for the counts of each client. */
		client_range_hours: z.literal(MEASUREMENT_HISTORY_LIMITS.clientRangeHours),
		latency_bucket_upper_bounds_ms: z
			.array(CountSchema)
			.length(MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.length),
		hours: z
			.array(MeasurementHistoryHourSchema)
			.max(MEASUREMENT_HISTORY_LIMITS.retentionHours),
	})
	.strict();

/** Validated provider-verified HTTP request observation for REST or MCP. */
export type RequestObservation = z.infer<typeof RequestObservationSchema>;
/** Validated successful feed preparation sample with millisecond duration. */
export type FeedPreparationObservation = z.infer<
	typeof FeedPreparationObservationSchema
>;
/** Validated v1 durable aggregate bounded to one UTC day. */
export type MeasurementAggregate = z.infer<typeof MeasurementAggregateSchema>;
/** Validated owner-subject selector for a protected measurements read. */
export type OwnerMeasurementsRequest = z.infer<
	typeof OwnerMeasurementsRequestSchema
>;
/** Route family label of one REST or MCP read lease. */
export type ReadSlotRoute = z.infer<typeof ReadSlotRouteSchema>;
/** Validated owner response with explicit unknown, stale, and coverage states. */
export type MeasurementResponse = z.infer<typeof MeasurementResponseSchema>;
/** Validated durable observations of one UTC hour. */
export type MeasurementHour = z.infer<typeof MeasurementHourSchema>;
/** Validated request counts of one client in one UTC hour. */
export type MeasurementHourClient = z.infer<typeof MeasurementHourClientSchema>;
/** Validated range of one history read. */
export type MeasurementHistoryRangeRequest = z.infer<
	typeof MeasurementHistoryRangeSchema
>;
/** Validated owner subject and range of one history read. */
export type OwnerMeasurementHistoryRequest = z.infer<
	typeof OwnerMeasurementHistoryRequestSchema
>;
/** Validated hour of the history answer. */
export type MeasurementHistoryHour = z.infer<
	typeof MeasurementHistoryHourSchema
>;
/** Validated owner answer of one history read. */
export type MeasurementHistoryResponse = z.infer<
	typeof MeasurementHistoryResponseSchema
>;
