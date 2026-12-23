/**
 * SQLite capture path of the memory resource (agent-memory spec, "Wire operations and revision
 * rules"). One capture runs in one Durable Object transaction. It checks authority, receipt,
 * key window, epoch, content and admission. Then it applies the transition table, writes the
 * note with its projection, and stores the receipt. A thrown error rolls back every row.
 * @packageDocumentation
 */

import {
	formatETag,
	isMemoryCaptureKeyInWindow,
	MEMORY_CAPTURE_GRANT_PER_MINUTE,
	MEMORY_CAPTURE_SESSION_MAX,
	type MemoryAuthorizationContext,
	type MemoryCaptureOutcome,
	type MemoryCaptureRequest,
	parseETag,
} from "@vaultwire/protocol";
import {
	decideMemoryCaptureAuthority,
	type MemoryReply,
	memoryFailureReply,
} from "@worker/application/memory";
import {
	captureEvidenceMarkdown,
	captureFingerprintState,
	captureRequestFingerprint,
	passesCaptureContentChecks,
	type RecalledText,
} from "@worker/application/memory-capture";
import { MemoryInFlight } from "@worker/application/memory-in-flight";
import {
	MEMORY_GENERAL_SCOPE,
	MEMORY_NOTE_MAX_BYTES,
	MEMORY_PILOT_ROOT,
	type MemoryNote,
	memoryFingerprint,
	serializeMemoryNote,
} from "@worker/application/memory-notes";
import { sha256Sync } from "@worker/application/sha256";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { SQLITE_CAPACITY_LIMITS } from "@worker/infrastructure/sqlite/capacity";
import { publishRenameAt } from "@worker/infrastructure/sqlite/history";
import { readMemoryGrantSnapshot } from "@worker/infrastructure/sqlite/memory";
import type { MemoryProjection } from "@worker/infrastructure/sqlite/memory-projection";
import {
	files,
	memoryArchive,
	memoryCaptureSessions,
	memoryConflicts,
	memoryLedger,
	memoryProjects,
	memoryReceipts,
	memoryRegistry,
	meta,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { publishTextAt } from "@worker/infrastructure/sqlite/text-publication";
import { and, asc, count, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/**
 * Admission limits of capture. Tests pass smaller values through construction.
 * - `sessionMax`: operations per grant and host session.
 * - `grantPerMinute`: operations per grant in 60 seconds, across sessions.
 * - `openConflicts`: open conflict records per project.
 * - `activePerScope`: current or suppressed heads per project.
 * - `archivePerProject`: archived notes per project.
 * - `pilotFiles`: live files under the pilot root.
 * - `liveFileLimit`: the vault live file limit. Capture keeps `freeFiles` of it free.
 * - `databaseLimitBytes`: the database byte limit.
 * - `noteBytes`: the UTF-8 bytes of one serialized note.
 * - `reconcileRoomBytes`: the database size below which the reconcile alarm can write. It is
 *   the vault database limit, the limit that the reconcile itself checks.
 */
export type MemoryCaptureLimits = Readonly<{
	sessionMax: number;
	grantPerMinute: number;
	openConflicts: number;
	activePerScope: number;
	archivePerProject: number;
	pilotFiles: number;
	liveFileLimit: number;
	freeFiles: number;
	databaseLimitBytes: number;
	noteBytes: number;
	reconcileRoomBytes: number;
}>;

/** Pilot limits of the agent-memory spec, "Resource and release gates". */
export const MEMORY_CAPTURE_LIMITS: MemoryCaptureLimits = Object.freeze({
	sessionMax: MEMORY_CAPTURE_SESSION_MAX,
	grantPerMinute: MEMORY_CAPTURE_GRANT_PER_MINUTE,
	openConflicts: 32,
	activePerScope: 128,
	archivePerProject: 512,
	pilotFiles: 2_000,
	liveFileLimit: SQLITE_CAPACITY_LIMITS.liveFileLimit,
	freeFiles: 1_000,
	databaseLimitBytes: SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
	noteBytes: MEMORY_NOTE_MAX_BYTES,
	reconcileRoomBytes: SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
});

/** Limits that a `created` write passed, so their open capacity issues resolve. */
const CREATE_LIMITS = [
	"database",
	"vault_files",
	"pilot_files",
	"active_entries",
];

/**
 * Limits that a `replaced` write passed, so their open capacity issues resolve. `conflicts` is
 * the open conflict slot check of every `replace`.
 */
const REPLACE_LIMITS = [
	"database",
	"vault_files",
	"pilot_files",
	"archive",
	"conflicts",
];

/** The reply of one capture, the same shape that the receipt stores. */
export type MemoryCaptureReply = MemoryReply;

/** Seconds that a `memory_unavailable` reply asks the adapter to wait: the reconcile delay. */
const RECONCILE_RETRY_SECONDS = 60;

/** One ledger row of a replacement prior, read before admission. */
type PriorHead = Readonly<{ memoryId: string; path: string; state: string }>;

/** Length of the rate window of a grant, in milliseconds. */
const GRANT_WINDOW_MS = 60_000;

/** First path after every path under the pilot root (`/` + 1 is `0`). */
const PILOT_ROOT_END = `${MEMORY_PILOT_ROOT.slice(0, -1)}0`;

/**
 * Thrown inside the transaction to roll back and return a refusal. `capacity` names the limit
 * of a `memory_capacity` or `conflict_capacity` refusal, so the owner issue is written after
 * the rollback.
 */
export class CaptureRefusal extends Error {
	/**
	 * Carry one refusal out of the transaction callback, so drizzle rolls the capture back.
	 *
	 * @param reply - The refusal to return after the rollback.
	 * @param capacity - Project and limit of a capacity refusal, else `undefined`.
	 * @param oversized - Distinguish the note byte limit from invalid note syntax for owner imports.
	 */
	constructor(
		readonly reply: MemoryCaptureReply,
		readonly capacity?: { projectId: string; limit: string },
		readonly oversized = false,
	) {
		super("capture refused");
	}
}

/** Thrown when the projection did not make a captured note the current head. */
class CaptureProjectionMismatch extends Error {}

/** Memory capture in one Vault Durable Object. */
export class SqliteMemoryCapture {
	private readonly db;
	private readonly limits: MemoryCaptureLimits;
	/** Set when a capture found the ledger out of step with the files. See `takeReconcileRequest`. */
	private reconcileRequested = false;

	/**
	 * Bind the capture path to the Vault storage. It writes nothing at construction.
	 *
	 * @param storage - Native storage of the Vault. Schema 13 must be current.
	 * @param ports - The projection that ordinary writes use (shared, so its watermark stays
	 *   in step), the clock in Unix milliseconds, a source of fresh UUIDv7 memory and conflict
	 *   IDs, optional smaller limits, and the in-flight slots of the Vault (own slots without it).
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly ports: {
			projection: MemoryProjection;
			now: () => number;
			newMemoryId: () => string;
			limits?: Partial<MemoryCaptureLimits>;
			inFlight?: MemoryInFlight;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
		this.limits = { ...MEMORY_CAPTURE_LIMITS, ...ports.limits };
		this.inFlight = ports.inFlight ?? new MemoryInFlight();
	}

	/** In-flight slots of the Vault. A new capture holds the capture slot while it runs. */
	private readonly inFlight: MemoryInFlight;

	/** Release of the capture slot that the running capture holds, if any. */
	private releaseSlot?: () => void;

	/**
	 * Run one capture in one transaction and return its reply. The check order is the binding
	 * order of the spec: authority, operation identity (already parsed), receipt, key window,
	 * epoch, content, the in-flight capture slot, rate admission, capacity admission, then the
	 * transition table. A refusal
	 * writes nothing except an owner `capacity` issue. The receipt stores every `200` and `412`
	 * reply, and the reply counts once for the session. Throws, after a full rollback, when the write
	 * or its projection fails.
	 *
	 * @param context - Provider-verified memory identity.
	 * @param request - Parsed capture request.
	 * @param captureEnabled - Whether the owner kill switch allows capture for the grant.
	 */
	capture(
		context: MemoryAuthorizationContext,
		request: MemoryCaptureRequest,
		captureEnabled: boolean,
	): MemoryCaptureReply {
		try {
			return this.db.transaction((tx) =>
				this.captureInTransaction(tx, context, request, captureEnabled),
			);
		} catch (error) {
			if (!(error instanceof CaptureRefusal)) throw error;
			const { capacity } = error;
			if (capacity)
				this.recordCapacityIssue(capacity.projectId, capacity.limit);
			return error.reply;
		} finally {
			this.releaseSlot?.();
			this.releaseSlot = undefined;
		}
	}

	/**
	 * Return whether a capture since the last call found a current head without its file, and
	 * clear the flag. The Vault then requests a reconcile alarm within 60 seconds.
	 */
	takeReconcileRequest(): boolean {
		const requested = this.reconcileRequested;
		this.reconcileRequested = false;
		return requested;
	}

	/**
	 * Record the owner issue of one capacity refusal in its own transaction. A failure is
	 * ignored, because the refusal must still reach the caller.
	 */
	private recordCapacityIssue(projectId: string, limit: string): void {
		try {
			this.db.transaction((tx) =>
				this.ports.projection.recordCapacityRefusal(tx, projectId, limit),
			);
		} catch {
			// The refusal stands without its issue. The next refusal tries again.
		}
	}

	/** Body of {@link capture} inside the open transaction. */
	private captureInTransaction(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		request: MemoryCaptureRequest,
		captureEnabled: boolean,
	): MemoryCaptureReply {
		const now = this.ports.now();
		const authority = decideMemoryCaptureAuthority({
			revoked:
				this.storage.sql
					.exec(
						"SELECT 1 FROM revoked_grants WHERE grant_id = ?",
						context.grant_id,
					)
					.toArray().length > 0,
			grant: readMemoryGrantSnapshot(this.storage, context),
			tokenScopes: context.scopes,
			captureEnabled,
		});
		if (!authority.ok) return memoryFailureReply(authority.code);
		if (!this.ports.projection.canProject)
			return memoryFailureReply("memory_disabled");
		const projectId = authority.projectId;
		const fingerprint = captureRequestFingerprint(request);
		const receipt = tx
			.select()
			.from(memoryReceipts)
			.where(
				and(
					eq(memoryReceipts.clientId, context.client_id),
					eq(memoryReceipts.key, request.key),
				),
			)
			.all()[0];
		if (receipt) {
			if (
				receipt.grantId !== context.grant_id ||
				receipt.fingerprint !== fingerprint
			)
				return memoryFailureReply("idempotency_mismatch");
			return {
				status: receipt.status,
				body: JSON.parse(receipt.body) as MemoryCaptureReply["body"],
			};
		}
		if (!isMemoryCaptureKeyInWindow(request.key, now))
			return memoryFailureReply("operation_expired");
		const epoch = this.readMeta(tx, "epoch");
		if (request.epoch !== epoch) return memoryFailureReply("epoch_mismatch");
		if (
			!passesCaptureContentChecks(
				request,
				this.recalledTexts(tx, projectId, epoch, request.recalled_ids),
			)
		)
			return memoryFailureReply("invalid_candidate");
		const release = this.inFlight.tryAcquire("capture");
		if (release === null) return memoryFailureReply("admission_limited");
		this.releaseSlot = release;
		const rate = this.rateRefusal(tx, context, request.session, now);
		if (rate) return rate;
		let prior: PriorHead | null = null;
		if (request.intent === "replace") {
			prior = this.priorHead(tx, projectId, request.prior.memory_id);
			if (this.openConflicts(tx, projectId) >= this.limits.openConflicts)
				throw new CaptureRefusal(memoryFailureReply("conflict_capacity"), {
					projectId,
					limit: "conflicts",
				});
			if (this.archived(tx, projectId) >= this.limits.archivePerProject)
				throw capacityRefusal(projectId, "archive");
		}
		const capacity = this.fileCapacityLimit(tx);
		if (capacity) throw capacityRefusal(projectId, capacity);
		const reply = this.transition(
			tx,
			context,
			request,
			{ projectId, epoch, now },
			prior,
		);
		if (reply.status === 503) return reply;
		this.storeReceipt(tx, context, request, fingerprint, reply, now);
		this.resolvePassedLimits(tx, projectId, reply);
		if (this.storage.sql.databaseSize > this.limits.databaseLimitBytes)
			throw capacityRefusal(projectId, "database");
		return reply;
	}

	/**
	 * Read the ledger row of a replacement prior in the bound project. Throws a refusal that
	 * writes nothing: `403 forbidden_scope` for a general-memory prior, `422 invalid_candidate`
	 * for an unknown ID. Two point reads at most.
	 */
	private priorHead(
		tx: VaultTransaction,
		projectId: string,
		memoryId: string,
	): PriorHead {
		const row = tx
			.select({
				memoryId: memoryLedger.memoryId,
				path: memoryLedger.path,
				state: memoryLedger.state,
			})
			.from(memoryLedger)
			.where(
				and(
					eq(memoryLedger.scope, projectId),
					eq(memoryLedger.memoryId, memoryId),
				),
			)
			.all()[0];
		if (row) return row;
		const general = tx
			.select({ memoryId: memoryLedger.memoryId })
			.from(memoryLedger)
			.where(
				and(
					eq(memoryLedger.scope, MEMORY_GENERAL_SCOPE),
					eq(memoryLedger.memoryId, memoryId),
				),
			)
			.all()[0];
		throw new CaptureRefusal(
			memoryFailureReply(general ? "forbidden_scope" : "invalid_candidate"),
		);
	}

	/**
	 * Resolve the open capacity issues of the limits that a write passed: the file, byte and
	 * active entry limits for `created`, and the file, byte and archive limits for `replaced`.
	 * The `reconcile` issue also resolves when the database is below the reconcile room. Any
	 * other reply (`duplicate`, `retired`, `412`) wrote no note and resolves nothing.
	 */
	private resolvePassedLimits(
		tx: VaultTransaction,
		projectId: string,
		reply: MemoryCaptureReply,
	): void {
		if (reply.status !== 200 || !("result" in reply.body)) return;
		const { result } = reply.body;
		if (result !== "created" && result !== "replaced") return;
		const limits = result === "created" ? CREATE_LIMITS : REPLACE_LIMITS;
		const room =
			this.storage.sql.databaseSize < this.limits.reconcileRoomBytes
				? ["reconcile"]
				: [];
		this.ports.projection.resolveCapacityRefusals(tx, projectId, [
			...limits,
			...room,
		]);
	}

	/**
	 * Refuse with `503 memory_unavailable` when a current head has no live file. The ledger is
	 * out of step with the files, so neither `retired` nor a second head is safe. It deletes the
	 * projection marker and flags a reconcile request. It stores no receipt. When the database
	 * has no reconcile room, the reconcile cannot repair the drift, so it also opens one owner
	 * `capacity` issue with the subject `<project_id>:reconcile`.
	 */
	private unavailable(
		tx: VaultTransaction,
		projectId: string,
	): MemoryCaptureReply {
		if (this.storage.sql.databaseSize >= this.limits.reconcileRoomBytes)
			this.ports.projection.recordCapacityRefusal(tx, projectId, "reconcile");
		this.ports.projection.invalidate(tx);
		this.reconcileRequested = true;
		return memoryFailureReply("memory_unavailable", RECONCILE_RETRY_SECONDS);
	}

	/**
	 * Apply the transition table. A `create` that would add a head checks the active entry limit
	 * first. Refusals inside the table throw {@link CaptureRefusal}, so nothing stays written.
	 * A stale prior, or a prior whose archive path holds a live file, gets the conflict path.
	 * A current head without a live file gets {@link unavailable}.
	 */
	private transition(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		request: MemoryCaptureRequest,
		at: Readonly<{ projectId: string; epoch: string; now: number }>,
		priorRow: PriorHead | null,
	): MemoryCaptureReply {
		const { projectId, epoch, now } = at;
		const candidate = {
			...request.candidate,
			condition: request.candidate.condition.trim(),
			learning: request.candidate.learning.trim(),
		};
		const fingerprint = memoryFingerprint(
			projectId,
			candidate.kind,
			candidate.condition,
			candidate.learning,
		);
		const matches = tx
			.select({
				memoryId: memoryLedger.memoryId,
				state: memoryLedger.state,
				path: memoryLedger.path,
			})
			.from(memoryLedger)
			.where(
				and(
					eq(memoryLedger.scope, projectId),
					eq(memoryLedger.fingerprint, fingerprint),
				),
			)
			.all();
		const display = this.displayPath(tx, projectId);
		const folder = `${MEMORY_PILOT_ROOT}repos/${display}/`;
		let prior: { memoryId: string; path: string } | null = null;
		if (request.intent === "replace" && priorRow) {
			const observed = parseETag(request.prior.etag);
			const live = this.liveRevision(tx, priorRow.path);
			if (priorRow.state === "current" && live === null)
				return this.unavailable(tx, projectId);
			const archiveTaken =
				this.liveRevision(tx, `${folder}archive/${priorRow.memoryId}.md`) !==
				null;
			if (
				priorRow.state !== "current" ||
				observed.epoch !== epoch ||
				observed.rev !== live ||
				archiveTaken
			)
				return this.conflict(tx, context, request, projectId, folder, now);
			prior = { memoryId: priorRow.memoryId, path: priorRow.path };
		}
		const state = captureFingerprintState(matches.map((row) => row.state));
		if (state === "current") {
			const current = matches.find(
				(row) => row.state === "current" || row.state === "suppressed",
			);
			const rev = current ? this.liveRevision(tx, current.path) : null;
			if (!current || rev === null) return this.unavailable(tx, projectId);
			return ok({
				result: "duplicate",
				memory_id: current.memoryId,
				etag: formatETag(epoch, rev),
			});
		}
		if (state === "retired" || (state === "superseded" && !prior))
			return ok({ result: "retired" });
		return this.writeHead(
			tx,
			context,
			{ ...at, folder, fingerprint, prior },
			{ ...candidate, evidence: captureEvidenceMarkdown(candidate.evidence) },
		);
	}

	/** Create one owner-approved head in the caller's batch transaction. A refusal must roll back the entire batch. */
	createImported(
		tx: VaultTransaction,
		scope: string,
		epoch: string,
		now: number,
		fingerprint: string,
		candidate: Pick<
			MemoryNote,
			"kind" | "condition" | "learning" | "source" | "evidence"
		>,
	): void {
		if (!this.ports.projection.canProject)
			throw new Error("Memory projection disabled");
		const capacity = this.fileCapacityLimit(tx);
		if (capacity) throw capacityRefusal(scope, capacity);
		const folder =
			scope === MEMORY_GENERAL_SCOPE
				? `${MEMORY_PILOT_ROOT}general/`
				: `${MEMORY_PILOT_ROOT}repos/${this.displayPath(tx, scope)}/`;
		const reply = this.writeHead(
			tx,
			{ client_id: "owner-console" },
			{ projectId: scope, epoch, now, fingerprint, folder, prior: null },
			candidate,
		);
		this.resolvePassedLimits(tx, scope, reply);
		if (this.storage.sql.databaseSize > this.limits.databaseLimitBytes)
			throw capacityRefusal(scope, "database");
	}

	/** Publish a fresh head and verify the projection before commit. Only a capture replacement can archive a prior head. */
	private writeHead(
		tx: VaultTransaction,
		context: Pick<MemoryAuthorizationContext, "client_id">,
		at: {
			projectId: string;
			epoch: string;
			now: number;
			fingerprint: string;
			folder: string;
			prior: { memoryId: string; path: string } | null;
		},
		candidate: Pick<
			MemoryNote,
			"kind" | "condition" | "learning" | "source" | "evidence"
		>,
	): MemoryCaptureReply {
		const { projectId, epoch, now, fingerprint, folder, prior } = at;
		if (!prior && this.activeHeads(tx, projectId) >= this.limits.activePerScope)
			throw capacityRefusal(projectId, "active_entries");
		const memoryId = this.ports.newMemoryId();
		const path = `${folder}${memoryId}.md`;
		const created = new Date(now).toISOString();
		const note = serializeMemoryNote({
			memoryId,
			scope: projectId,
			kind: candidate.kind,
			status: "current",
			created,
			updated: created,
			source: candidate.source,
			supersedes: prior?.memoryId ?? null,
			condition: candidate.condition,
			learning: candidate.learning,
			evidence: candidate.evidence,
		});
		if (!note.ok || utf8Length(note.text) > this.limits.noteBytes)
			throw new CaptureRefusal(
				memoryFailureReply("invalid_candidate"),
				undefined,
				note.ok || note.reason === "oversized",
			);
		if (this.liveRevision(tx, path) !== null)
			throw new Error("Memory note path is taken");
		if (prior) {
			this.ports.projection.supersedeHead(tx, projectId, prior.memoryId);
			const archivePath = `${folder}archive/${prior.memoryId}.md`;
			publishRenameAt(tx, context, prior.path, archivePath, now);
			this.ports.projection.afterFileChange(tx, {
				op: "rename",
				from: prior.path,
				to: archivePath,
			});
			tx.insert(memoryArchive)
				.values({
					projectId,
					memoryId: prior.memoryId,
					path: archivePath,
					archivedAt: now,
				})
				.run();
		}
		tx.insert(memoryLedger)
			.values({
				scope: projectId,
				memoryId,
				path,
				headRev: null,
				state: "current",
				supersedes: prior?.memoryId ?? null,
				fingerprint,
				ledgerRev: 1,
				createdAt: now,
				updatedAt: now,
			})
			.run();
		const published = this.publishNote(tx, context, path, note.text, now);
		this.ports.projection.afterFileChange(tx, { op: "put", path });
		const head = tx
			.select({ state: memoryLedger.state, headRev: memoryLedger.headRev })
			.from(memoryLedger)
			.where(
				and(
					eq(memoryLedger.scope, projectId),
					eq(memoryLedger.memoryId, memoryId),
				),
			)
			.all()[0];
		if (head?.state !== "current" || head.headRev !== published)
			throw new CaptureProjectionMismatch(
				"The projection did not make the captured note current",
			);
		const etag = formatETag(epoch, published);
		return prior
			? ok({
					result: "replaced",
					memory_id: memoryId,
					etag,
					supersedes: prior.memoryId,
				})
			: ok({ result: "created", memory_id: memoryId, etag });
	}

	/**
	 * Write the separate, absent-only conflict record of a stale replacement under
	 * `conflicts/<conflict_id>.md` in the project folder, with its open `memory_conflicts` row.
	 * The target head does not change. Returns `412 conflict` with the conflict ID.
	 */
	private conflict(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		request: Extract<MemoryCaptureRequest, { intent: "replace" }>,
		projectId: string,
		folder: string,
		now: number,
	): MemoryCaptureReply {
		const conflictId = this.ports.newMemoryId();
		const path = `${folder}conflicts/${conflictId}.md`;
		if (this.liveRevision(tx, path) !== null)
			throw new Error("Memory conflict path is taken");
		const { candidate } = request;
		const text = [
			"---",
			`conflict_id: ${conflictId}`,
			`project_id: ${JSON.stringify(projectId)}`,
			`prior: ${request.prior.memory_id}`,
			`observed_etag: ${JSON.stringify(request.prior.etag)}`,
			`kind: ${candidate.kind}`,
			`created: ${new Date(now).toISOString()}`,
			"---",
			"",
			"## Condition",
			"",
			candidate.condition.trim(),
			"",
			"## Learning",
			"",
			candidate.learning.trim(),
			"",
			"## Evidence",
			"",
			captureEvidenceMarkdown(candidate.evidence),
			"",
		].join("\n");
		this.publishNote(tx, context, path, text, now);
		this.ports.projection.afterFileChange(tx, { op: "put", path });
		tx.insert(memoryConflicts)
			.values({
				conflictId,
				projectId,
				path,
				state: "open",
				clientId: context.client_id,
				key: request.key,
				createdAt: now,
				resolvedAt: null,
			})
			.run();
		return {
			status: 412,
			body: {
				error: "conflict",
				message:
					"The observed head is not current. A conflict record holds the candidate.",
				conflict_id: conflictId,
			},
		};
	}

	/** Publish one text file with the ordinary PUT path. Returns its new revision. */
	private publishNote(
		tx: VaultTransaction,
		context: Pick<MemoryAuthorizationContext, "client_id">,
		path: string,
		text: string,
		now: number,
	): number {
		const bytes = new TextEncoder().encode(text);
		const hash = Array.from(sha256Sync(bytes), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		publishTextAt(tx, context, path, text, hash, bytes.byteLength, now);
		const rev = this.liveRevision(tx, path);
		if (rev === null) throw new Error("Memory note did not publish");
		return rev;
	}

	/**
	 * Refuse a session at its operation limit, or a grant at its rate limit in the last 60
	 * seconds. The grant refusal carries `retry_after`: the seconds until its oldest counted
	 * receipt leaves the window.
	 */
	private rateRefusal(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		session: string,
		now: number,
	): MemoryCaptureReply | null {
		const admitted =
			tx
				.select({ admitted: memoryCaptureSessions.admitted })
				.from(memoryCaptureSessions)
				.where(
					and(
						eq(memoryCaptureSessions.grantId, context.grant_id),
						eq(memoryCaptureSessions.sessionId, session),
					),
				)
				.all()[0]?.admitted ?? 0;
		if (admitted >= this.limits.sessionMax) return memoryFailureReply("capped");
		const recent = tx
			.select({ at: memoryReceipts.at })
			.from(memoryReceipts)
			.where(
				and(
					gt(memoryReceipts.at, now - GRANT_WINDOW_MS),
					eq(memoryReceipts.grantId, context.grant_id),
				),
			)
			.orderBy(asc(memoryReceipts.at))
			.limit(this.limits.grantPerMinute)
			.all();
		if (recent.length < this.limits.grantPerMinute) return null;
		const oldest = recent[0]?.at ?? now;
		return memoryFailureReply(
			"capped",
			Math.max(1, Math.ceil((oldest + GRANT_WINDOW_MS - now) / 1000)),
		);
	}

	/**
	 * Name the file or byte limit that one more memory file would cross, or `null`. The limits
	 * are the database byte limit, the live files of the vault plus the free reserve, and the
	 * live files under the pilot root.
	 */
	private fileCapacityLimit(tx: VaultTransaction): string | null {
		if (this.storage.sql.databaseSize >= this.limits.databaseLimitBytes)
			return "database";
		const liveFiles = Number(this.readMeta(tx, "live_file_count"));
		if (liveFiles + 1 > this.limits.liveFileLimit - this.limits.freeFiles)
			return "vault_files";
		const pilot =
			tx
				.select({ n: count() })
				.from(files)
				.where(
					and(
						gte(files.path, MEMORY_PILOT_ROOT),
						lt(files.path, PILOT_ROOT_END),
						eq(files.deleted, 0),
					),
				)
				.all()[0]?.n ?? 0;
		return pilot + 1 > this.limits.pilotFiles ? "pilot_files" : null;
	}

	/**
	 * Store the reply as the receipt of `(client_id, key)` and count the operation for its
	 * session. Only `200` and `412` replies reach this point.
	 */
	private storeReceipt(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		request: MemoryCaptureRequest,
		fingerprint: string,
		reply: MemoryCaptureReply,
		now: number,
	): void {
		tx.insert(memoryReceipts)
			.values({
				clientId: context.client_id,
				key: request.key,
				grantId: context.grant_id,
				fingerprint,
				status: reply.status,
				body: JSON.stringify(reply.body),
				at: now,
			})
			.run();
		tx.insert(memoryCaptureSessions)
			.values({
				grantId: context.grant_id,
				sessionId: request.session,
				admitted: 1,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: [
					memoryCaptureSessions.grantId,
					memoryCaptureSessions.sessionId,
				],
				set: {
					admitted: sqlIncrement(),
					updatedAt: now,
				},
			})
			.run();
	}

	/**
	 * Condition and conclusion of each recalled ID that is a current registry row of the project
	 * or of general memory under the current epoch. At most nine point reads.
	 */
	private recalledTexts(
		tx: VaultTransaction,
		projectId: string,
		epoch: string,
		ids: readonly string[],
	): RecalledText[] {
		if (ids.length === 0) return [];
		return tx
			.select({
				condition: memoryRegistry.condition,
				conclusion: memoryRegistry.conclusion,
			})
			.from(memoryRegistry)
			.where(
				and(
					inArray(memoryRegistry.scope, [projectId, MEMORY_GENERAL_SCOPE]),
					inArray(memoryRegistry.memoryId, [...ids]),
					eq(memoryRegistry.epoch, epoch),
				),
			)
			.all();
	}

	/** Open conflict records of one project. One indexed range count. */
	private openConflicts(tx: VaultTransaction, projectId: string): number {
		return (
			tx
				.select({ n: count() })
				.from(memoryConflicts)
				.where(
					and(
						eq(memoryConflicts.projectId, projectId),
						eq(memoryConflicts.state, "open"),
					),
				)
				.all()[0]?.n ?? 0
		);
	}

	/** Archived notes of one project. One primary-key range count. */
	private archived(tx: VaultTransaction, projectId: string): number {
		return (
			tx
				.select({ n: count() })
				.from(memoryArchive)
				.where(eq(memoryArchive.projectId, projectId))
				.all()[0]?.n ?? 0
		);
	}

	/** Current or suppressed heads of one project. */
	private activeHeads(tx: VaultTransaction, projectId: string): number {
		return (
			tx
				.select({ n: count() })
				.from(memoryLedger)
				.where(
					and(
						eq(memoryLedger.scope, projectId),
						inArray(memoryLedger.state, ["current", "suppressed"]),
					),
				)
				.all()[0]?.n ?? 0
		);
	}

	/** The display folder of one project. Throws when the project row is gone. */
	private displayPath(tx: VaultTransaction, projectId: string): string {
		const row = tx
			.select({ displayPath: memoryProjects.displayPath })
			.from(memoryProjects)
			.where(eq(memoryProjects.projectId, projectId))
			.all()[0];
		if (!row) throw new Error("Memory project is missing");
		return row.displayPath;
	}

	/** The revision of the live file at `path`, or `null` when no live file is there. */
	private liveRevision(tx: VaultTransaction, path: string): number | null {
		const row = tx
			.select({ rev: files.rev, deleted: files.deleted })
			.from(files)
			.where(eq(files.path, path))
			.all()[0];
		return row && row.deleted === 0 ? row.rev : null;
	}

	/** Read one `meta` value. Throws when it is absent. */
	private readMeta(tx: VaultTransaction, key: string): string {
		const value = tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, key))
			.all()[0]?.value;
		if (value === undefined) throw new Error(`Missing vault ${key}`);
		return value;
	}
}

/** The `507 memory_capacity` refusal of one limit, with its owner issue data. */
function capacityRefusal(projectId: string, limit: string): CaptureRefusal {
	return new CaptureRefusal(memoryFailureReply("memory_capacity"), {
		projectId,
		limit,
	});
}

/** A `200` reply with one outcome of the transition table. */
function ok(outcome: MemoryCaptureOutcome): MemoryCaptureReply {
	return { status: 200, body: outcome };
}

/** UTF-8 byte length of a string. */
function utf8Length(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

/** SQL expression that adds 1 to the admitted count of a session row. */
function sqlIncrement() {
	return sql`${memoryCaptureSessions.admitted} + 1`;
}
