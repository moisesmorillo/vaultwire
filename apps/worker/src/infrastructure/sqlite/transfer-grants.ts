/**
 * SQLite storage of signed attachment transfer grants (schema 14, guide records since schema 17).
 * Each call runs in one synchronous transaction, so a lookup, a policy check, and a state change
 * see one state.
 * @packageDocumentation
 */
import type {
	AuthorizationContext,
	TransferGrantIssueResult,
	TransferGrantLookupResult,
} from "@vaultwire/protocol";
import {
	AuthorizationContextSchema,
	classifyFilePath,
	EMPTY_PAYLOAD_HASH,
	EpochSchema,
	FOLDER_GUIDE_LIMITS,
	formatETag,
	PathSchema,
	parseETag,
	TransferGrantIssueRequestSchema,
	TransferGrantKindSchema,
	TransferTokenHashSchema,
} from "@vaultwire/protocol";
import {
	AdmissionDenied,
	type PreparedOperation,
	prepareOperation,
} from "@worker/application/admission";
import {
	MAX_OPEN_TRANSFER_GRANTS,
	TRANSFER_GRANT_LIFETIME_MS,
} from "@worker/application/attachment-transfers";
import { FileOperationDenied } from "@worker/application/files";
import type {
	GuideDeliveryRecord,
	GuideWriteGate,
} from "@worker/application/folder-guides";
import {
	assertPolicyInTransaction,
	type SqliteAdmissionAuthority,
} from "@worker/infrastructure/sqlite/admission";
import { passGuideGateInTransaction } from "@worker/infrastructure/sqlite/folder-guides";
import {
	files,
	revokedGrants,
	transferGrants,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, asc, count, eq, gt, isNull, lte, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Issue, lookup, and one-use state of transfer grants in one Vault's native storage. */
export class SqliteTransferGrants {
	private readonly db;

	/**
	 * Open a Drizzle session over the Vault storage. Schema bootstrap stays separate.
	 * @param storage - Native storage of the Vault Durable Object. Schema 14 must be current.
	 * @param admissions - Shared admission authority for the create-only precondition check.
	 * @param now - Clock in Unix milliseconds for expiry, creation, and use times.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly admissions: SqliteAdmissionAuthority,
		private readonly now: () => number,
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Store one grant for `context` under the token hash. Invalid input returns `invalid_request`.
	 * An upload grant passes the same policy and absent-path check as a create-only put, so a live
	 * path returns `precondition_failed` or `path_collision`. A download grant needs an attachment
	 * path (not Markdown, Canvas, or Base), else `invalid_request`, and the exact current, live
	 * ETag and digest of a blob, else `precondition_failed`. The transaction first
	 * deletes expired rows. This is the only pruning step, so dead rows stay until the next issue;
	 * the per-client cap bounds the open rows. It then refuses a client that holds `MAX_OPEN_TRANSFER_GRANTS` open
	 * grants with `admission_limited` until its first grant expires.
	 *
	 * An upload grant with `gate` runs the write gate on its path after the policy check and before
	 * the create-only check: `guide_config_invalid`, `guide_protected`, `guide_unusable`, or
	 * `guide_required` stores nothing. On a pass the row stores the live chain records as JSON in
	 * `guide_records`, the records that a later `PUT` must still match. An upload grant without a
	 * gate stores `[]`. A download grant ignores `gate` and stores `NULL`.
	 */
	async issue(
		context: unknown,
		input: unknown,
		gate?: GuideWriteGate,
	): Promise<TransferGrantIssueResult> {
		const identity = AuthorizationContextSchema.safeParse(context);
		const request = TransferGrantIssueRequestSchema.safeParse(input);
		if (!identity.success || !request.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		const grant = request.data;
		if (classifyFilePath(grant.path) !== "other")
			return { ok: false, failure: { kind: "invalid_request" } };
		let prepared: PreparedOperation;
		try {
			prepared = await prepareOperation(
				identity.data,
				grant.kind === "upload"
					? {
							op: "put",
							paths: [grant.path],
							precondition: { kind: "absent" },
							epoch: grant.epoch,
							payload_hash: grant.hash,
							size: grant.size,
						}
					: {
							op: "read",
							paths: [grant.path],
							precondition: { kind: "none" },
							epoch: parseETag(grant.etag).epoch,
							payload_hash: EMPTY_PAYLOAD_HASH,
							size: 0,
						},
			);
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
		const now = this.now();
		const expiresAt = now + TRANSFER_GRANT_LIFETIME_MS;
		try {
			return this.db.transaction((tx): TransferGrantIssueResult => {
				tx.delete(transferGrants)
					.where(lte(transferGrants.expiresAt, now))
					.run();
				let epoch: string;
				let guideRecords: GuideDeliveryRecord[] | null = null;
				if (grant.kind === "upload") {
					assertPolicyInTransaction(tx, identity.data, prepared);
					guideRecords = [];
					if (gate !== undefined) {
						const checked = passGuideGateInTransaction(tx, gate, grant.path);
						if (!checked.ok) return { ok: false, failure: checked.failure };
						guideRecords = checked.records;
					}
					this.admissions.assertPreconditionsInTransaction(
						tx,
						identity.data,
						prepared,
					);
					epoch = grant.epoch;
				} else {
					epoch = assertPolicyInTransaction(tx, identity.data, prepared);
					const current = tx
						.select({
							rev: files.rev,
							hash: files.hash,
							kind: files.kind,
							deleted: files.deleted,
						})
						.from(files)
						.where(eq(files.path, grant.path))
						.all()[0];
					if (
						!current ||
						current.deleted === 1 ||
						current.kind !== "blob" ||
						formatETag(epoch, current.rev) !== grant.etag ||
						current.hash !== grant.hash
					)
						return {
							ok: false,
							failure: {
								kind: "precondition_failed",
								...(current
									? {
											etag: formatETag(epoch, current.rev),
											hash: current.deleted === 1 ? "" : current.hash,
											deleted: current.deleted === 1,
										}
									: {}),
							},
						};
				}
				const open = and(
					eq(transferGrants.clientId, identity.data.client_id),
					eq(transferGrants.state, "open"),
					gt(transferGrants.expiresAt, now),
				);
				const held = tx
					.select({ total: count() })
					.from(transferGrants)
					.where(open)
					.all()[0]?.total;
				if ((held ?? 0) >= MAX_OPEN_TRANSFER_GRANTS) {
					const first = tx
						.select({ expiresAt: transferGrants.expiresAt })
						.from(transferGrants)
						.where(open)
						.orderBy(asc(transferGrants.expiresAt))
						.limit(1)
						.all()[0];
					return {
						ok: false,
						failure: {
							kind: "admission_limited",
							retry_after_seconds: Math.max(
								1,
								Math.ceil(((first?.expiresAt ?? now) - now) / 1_000),
							),
						},
					};
				}
				tx.insert(transferGrants)
					.values({
						tokenHash: grant.token_hash,
						kind: grant.kind,
						clientId: identity.data.client_id,
						grantId: identity.data.grant_id,
						scopes: identity.data.scopes.join(" "),
						path: grant.path,
						epoch,
						hash: grant.hash,
						size: grant.size,
						etag: grant.kind === "download" ? grant.etag : null,
						state: "open",
						createdAt: now,
						expiresAt,
						usedAt: null,
						guideRecords:
							guideRecords === null ? null : JSON.stringify(guideRecords),
					})
					.run();
				return { ok: true, expires_at: expiresAt };
			});
		} catch (error) {
			if (
				error instanceof AdmissionDenied ||
				error instanceof FileOperationDenied
			)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}

	/**
	 * Return the live grant of `kind` for a token hash without changing it. Unknown, expired,
	 * other-kind, and used download grants return one `not_found`, so the answer reveals nothing
	 * about other tokens. A completed upload grant stays visible until it expires, for receipt
	 * replay. A revoked issuing grant returns `revoked`. A stored context without `vault:write`
	 * (upload) or `vault:read` (download) returns `forbidden_scope`.
	 */
	find(tokenHash: unknown, kind: unknown): TransferGrantLookupResult {
		const hash = TransferTokenHashSchema.safeParse(tokenHash);
		const route = TransferGrantKindSchema.safeParse(kind);
		if (!hash.success || !route.success)
			return { ok: false, failure: { kind: "not_found" } };
		const now = this.now();
		return this.db.transaction((tx): TransferGrantLookupResult => {
			const row = tx
				.select()
				.from(transferGrants)
				.where(eq(transferGrants.tokenHash, hash.data))
				.all()[0];
			if (
				!row ||
				row.kind !== route.data ||
				row.expiresAt <= now ||
				(row.kind === "download" && row.state !== "open")
			)
				return { ok: false, failure: { kind: "not_found" } };
			const revoked = tx
				.select({ grantId: revokedGrants.grantId })
				.from(revokedGrants)
				.where(eq(revokedGrants.grantId, row.grantId))
				.all();
			if (revoked.length > 0)
				return { ok: false, failure: { kind: "revoked" } };
			const context: AuthorizationContext = AuthorizationContextSchema.parse({
				client_id: row.clientId,
				grant_id: row.grantId,
				scopes: row.scopes === "" ? [] : row.scopes.split(" "),
			});
			if (
				!context.scopes.includes(
					row.kind === "upload" ? "vault:write" : "vault:read",
				)
			)
				return { ok: false, failure: { kind: "forbidden_scope" } };
			return {
				ok: true,
				grant: {
					kind: row.kind,
					context,
					path: row.path,
					epoch: row.epoch,
					hash: row.hash,
					size: row.size,
					etag: row.etag,
				},
			};
		});
	}

	/**
	 * Return the folder-guide records that the upload grant of `tokenHash` stored at issue, for the
	 * write gate of its `PUT`. The lookup ignores expiry and state, because the caller already
	 * found the grant live, and the records never change after issue. It fails closed: a missing
	 * row, a download grant, a row of another client, a legacy `NULL` value, and a stored value
	 * that is not a valid record list all return no records. With no records, the gate passes only
	 * for an empty guide chain.
	 */
	guideRecords(tokenHash: string, clientId: string): GuideDeliveryRecord[] {
		const row = this.db
			.select({
				kind: transferGrants.kind,
				clientId: transferGrants.clientId,
				guideRecords: transferGrants.guideRecords,
			})
			.from(transferGrants)
			.where(eq(transferGrants.tokenHash, tokenHash))
			.all()[0];
		if (row?.kind !== "upload" || row.clientId !== clientId) return [];
		return parseStoredGuideRecords(row.guideRecords);
	}

	/**
	 * Mark one unexpired grant used. A download changes only from `open`, so exactly one caller
	 * gets `true`. An upload stores `etag` as its receipt and returns `true` for a first mark or
	 * the same ETag again. Anything else returns `false` and changes nothing.
	 */
	markUsed(tokenHash: unknown, kind: unknown, etag?: unknown): boolean {
		const hash = TransferTokenHashSchema.safeParse(tokenHash);
		const route = TransferGrantKindSchema.safeParse(kind);
		if (!hash.success || !route.success) return false;
		const now = this.now();
		const live = and(
			eq(transferGrants.tokenHash, hash.data),
			eq(transferGrants.kind, route.data),
			gt(transferGrants.expiresAt, now),
		);
		if (route.data === "download")
			return (
				this.db
					.update(transferGrants)
					.set({ state: "used", usedAt: now })
					.where(and(live, eq(transferGrants.state, "open")))
					.returning({ tokenHash: transferGrants.tokenHash })
					.all().length === 1
			);
		if (typeof etag !== "string") return false;
		return this.db.transaction((tx) => {
			const row = tx
				.select({ usedAt: transferGrants.usedAt })
				.from(transferGrants)
				.where(
					and(
						live,
						or(isNull(transferGrants.etag), eq(transferGrants.etag, etag)),
					),
				)
				.all()[0];
			if (!row) return false;
			tx.update(transferGrants)
				.set({ state: "used", etag, usedAt: row.usedAt ?? now })
				.where(eq(transferGrants.tokenHash, hash.data))
				.run();
			return true;
		});
	}
}

/**
 * Parse the stored `guide_records` JSON of an upload grant. A valid value is an array of at most 8
 * objects with exactly `epoch` (a vault epoch), `path` (a canonical protocol path), and `rev` (a
 * positive safe integer). `NULL`, malformed JSON, and any other shape return an empty list, so a
 * damaged row never widens what the gate accepts.
 */
function parseStoredGuideRecords(value: string | null): GuideDeliveryRecord[] {
	if (value === null) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return [];
	}
	if (
		!Array.isArray(parsed) ||
		parsed.length > FOLDER_GUIDE_LIMITS.maxChain ||
		!parsed.every(isStoredGuideRecord)
	)
		return [];
	return parsed;
}

/** Whether one stored item is exactly a valid `{epoch, path, rev}` delivery record. */
function isStoredGuideRecord(item: unknown): item is GuideDeliveryRecord {
	if (typeof item !== "object" || item === null || Array.isArray(item))
		return false;
	const record = item as Record<string, unknown>;
	const path = PathSchema.safeParse(record.path);
	return (
		Object.keys(record).length === 3 &&
		EpochSchema.safeParse(record.epoch).success &&
		path.success &&
		path.data === record.path &&
		typeof record.rev === "number" &&
		Number.isSafeInteger(record.rev) &&
		record.rev > 0
	);
}
