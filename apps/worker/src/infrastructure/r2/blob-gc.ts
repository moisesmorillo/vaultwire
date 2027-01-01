import type {
	BlobGcListedObject,
	BlobGcObjectStore,
} from "@worker/application/blob-gc";
import type {
	BlobGcGuardRead,
	BlobGcGuardState,
	BlobGcHold,
	BlobGcReportKey,
} from "@worker/application/blob-gc-guard";

/**
 * Key of the one object that holds the guard of the cleanup: the position of the database, the
 * latch and the holds. It is outside the `blobs/` prefix, so no inventory lists it and no
 * cleanup deletes it. A restore of the database does not change it.
 */
export const BLOB_GC_GUARD_KEY = "service/cleanup-guard.json";

/** Maximum keys returned by one R2 inventory request. */
const R2_BLOB_GC_PAGE_SIZE = 1_000;

/** Lists and deletes only canonical content-addressed keys under the blobs prefix. */
export class R2BlobGcStore implements BlobGcObjectStore {
	/** Bind the existing private bucket without exposing archive keys to GC. */
	constructor(private readonly bucket: R2Bucket) {}

	/**
	 * Read one R2 page under `blobs/`, with the upload time of each object in Unix milliseconds.
	 * Other prefixes, including backups, stay excluded.
	 */
	async list(cursor: string | null): Promise<{
		objects: readonly BlobGcListedObject[];
		cursor: string | null;
	}> {
		const page = await this.bucket.list({
			prefix: "blobs/",
			limit: R2_BLOB_GC_PAGE_SIZE,
			...(cursor === null ? {} : { cursor }),
		});
		if (
			page.truncated &&
			(typeof page.cursor !== "string" || page.cursor.length === 0)
		)
			throw new Error("R2 blob inventory page lacks its continuation cursor");
		const objects = page.objects.flatMap((object) => {
			const match = /^blobs\/([0-9a-f]{64})$/.exec(object.key);
			return match && Number.isSafeInteger(object.size) && object.size >= 0
				? [
						{
							hash: match[1] ?? "",
							size: object.size,
							// Without a valid upload time the object counts as new.
							uploadedAt:
								object.uploaded instanceof Date
									? object.uploaded.getTime()
									: Number.NaN,
						},
					]
				: [];
		});
		return { objects, cursor: page.truncated ? (page.cursor ?? null) : null };
	}

	/** Delete a bounded set of canonical content keys and never address another prefix. */
	async delete(hashes: readonly string[]): Promise<void> {
		if (
			hashes.length > 100 ||
			hashes.some((hash) => !/^[0-9a-f]{64}$/.test(hash))
		)
			throw new Error("Invalid blob garbage-collection delete batch");
		await this.bucket.delete(hashes.map((hash) => `blobs/${hash}`));
	}

	/**
	 * Read the guard object at {@link BLOB_GC_GUARD_KEY}. An absent object and an object that
	 * does not decode are different results: the second one fails closed in the caller. The
	 * version is the ETag of the object.
	 */
	async readGuard(): Promise<BlobGcGuardRead> {
		const object = await this.bucket.get(BLOB_GC_GUARD_KEY);
		if (object === null) return { kind: "absent" };
		const state = decodeGuard(await object.text());
		return state === null
			? { kind: "invalid", version: object.etag }
			: { kind: "state", version: object.etag, state };
	}

	/**
	 * Write the guard object only while its ETag is `version`, or only while no object exists
	 * when `version` is `null`. The bucket applies the condition in the same request as the
	 * write. Give the new ETag, or `null` when the condition failed.
	 */
	async writeGuard(
		state: BlobGcGuardState,
		version: string | null,
	): Promise<string | null> {
		const written = await this.bucket.put(
			BLOB_GC_GUARD_KEY,
			JSON.stringify({
				version: GUARD_FORMAT,
				epoch: state.epoch,
				head_seq: state.headSeq,
				head_id: state.headId,
				latched_at: state.latchedAt,
				hold_all_until: state.holdAllUntil,
				holds: state.holds,
				// An object without a confirmation keeps the earlier form.
				...(state.confirmedReport
					? { confirmed_report: state.confirmedReport }
					: {}),
			}),
			{
				onlyIf:
					version === null
						? { etagDoesNotMatch: "*" }
						: { etagMatches: version },
			},
		);
		return written === null ? null : written.etag;
	}
}

/** Format number of the guard object. An object with another number does not decode. */
const GUARD_FORMAT = 2;

/** Tell if `value` is `null` or a Unix time in milliseconds. */
function isTimeOrNull(value: unknown): value is number | null {
	return (
		value === null ||
		(typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
	);
}

/** Tell if `value` is a safe integer that is not negative: a time, a count or a size. */
function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Decode the text of the guard object. `null` for each text that is not a complete guard. */
function decodeGuard(text: string): BlobGcGuardState | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const { version, epoch, head_seq, head_id, latched_at, hold_all_until } =
		parsed as Record<string, unknown>;
	const rawHolds = (parsed as Record<string, unknown>).holds;
	const rawReport = (parsed as Record<string, unknown>).confirmed_report;
	let confirmedReport: BlobGcReportKey | undefined;
	if (rawReport !== undefined && rawReport !== null) {
		const { at, count, bytes, activation } = (
			typeof rawReport === "object" ? rawReport : {}
		) as Record<string, unknown>;
		// A confirmation that does not decode makes the whole guard invalid: it fails closed.
		if (!isCount(at) || !isCount(count) || !isCount(bytes)) return null;
		if (
			activation !== undefined &&
			(typeof activation !== "string" || !activation)
		)
			return null;
		confirmedReport = {
			at,
			count,
			bytes,
			...(activation ? { activation } : {}),
		};
	}
	if (
		version !== GUARD_FORMAT ||
		!(
			epoch === null ||
			(typeof epoch === "string" && /^[0-9a-f]{32}$/.test(epoch))
		) ||
		typeof head_seq !== "number" ||
		!Number.isSafeInteger(head_seq) ||
		head_seq < 0 ||
		!(
			head_id === null ||
			(typeof head_id === "string" && /^[0-9a-f]{64}$/.test(head_id))
		) ||
		!isTimeOrNull(latched_at) ||
		!isTimeOrNull(hold_all_until) ||
		typeof rawHolds !== "object" ||
		rawHolds === null ||
		Array.isArray(rawHolds)
	)
		return null;
	const holds: Record<string, BlobGcHold> = {};
	for (const [hash, hold] of Object.entries(rawHolds)) {
		const { at, pending, earlier } = (hold ?? {}) as Record<string, unknown>;
		if (
			!/^[0-9a-f]{64}$/.test(hash) ||
			typeof at !== "number" ||
			!Number.isSafeInteger(at) ||
			at < 0 ||
			typeof pending !== "boolean" ||
			(earlier !== undefined && earlier !== true)
		)
			return null;
		holds[hash] = earlier ? { at, pending, earlier } : { at, pending };
	}
	return {
		epoch,
		headSeq: head_seq,
		headId: head_id,
		latchedAt: latched_at,
		holdAllUntil: hold_all_until,
		holds,
		...(confirmedReport ? { confirmedReport } : {}),
	};
}
