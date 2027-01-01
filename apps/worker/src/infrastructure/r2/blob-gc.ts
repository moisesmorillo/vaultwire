import type {
	BlobGcListedObject,
	BlobGcObjectStore,
	BlobGcPosition,
} from "@worker/application/blob-gc";

/**
 * Key of the one object that holds the rollback guard of the cleanup. It is outside the
 * `blobs/` prefix, so no inventory lists it and no cleanup deletes it. A restore of the
 * database does not change it.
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
	 * Read the rollback guard from {@link BLOB_GC_GUARD_KEY}. `null` when the object is absent.
	 * @throws When the object does not hold an epoch and a head sequence.
	 */
	async readGuard(): Promise<BlobGcPosition | null> {
		const object = await this.bucket.get(BLOB_GC_GUARD_KEY);
		if (object === null) return null;
		const parsed: unknown = JSON.parse(await object.text());
		const { epoch, head_seq } = (parsed ?? {}) as Record<string, unknown>;
		if (
			typeof epoch !== "string" ||
			!/^[0-9a-f]{32}$/.test(epoch) ||
			typeof head_seq !== "number" ||
			!Number.isSafeInteger(head_seq) ||
			head_seq < 0
		)
			throw new Error("Invalid blob cleanup rollback guard");
		return { epoch, headSeq: head_seq };
	}

	/** Write the rollback guard to {@link BLOB_GC_GUARD_KEY}. */
	async writeGuard(position: BlobGcPosition): Promise<void> {
		await this.bucket.put(
			BLOB_GC_GUARD_KEY,
			JSON.stringify({ epoch: position.epoch, head_seq: position.headSeq }),
		);
	}
}
