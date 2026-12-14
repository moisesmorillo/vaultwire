/**
 * Literal memory recall over the current-only registry (agent-memory spec, "Recall when needed").
 * One synchronous transaction checks authority, admits and counts the recall, reads the two
 * authorized scope ranges and the epoch, and ranks. So every snippet carries the live ETag of
 * the same snapshot. The contract is in `docs/api/memory-recall.md`.
 * @packageDocumentation
 */
import type {
	MemoryAuthorizationContext,
	MemoryRecallRequest,
	MemoryRecallResult,
} from "@vaultwire/protocol";
import { memoryQueryTerms } from "@vaultwire/protocol";
import {
	decideMemoryRecallAuthority,
	type MemoryRecallReply,
	memoryFailureReply,
} from "@worker/application/memory";
import { MemoryInFlight } from "@worker/application/memory-in-flight";
import { MEMORY_GENERAL_SCOPE } from "@worker/application/memory-notes";
import {
	decideMemoryRecallAdmission,
	type MemoryRecallCandidate,
	type MemoryRecallKind,
	memoryRecallSnippet,
	rankMemoryRecall,
} from "@worker/application/memory-recall";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { readMemoryGrantSnapshot } from "@worker/infrastructure/sqlite/memory";
import { MEMORY_CAPTURE_LIMITS } from "@worker/infrastructure/sqlite/memory-capture";
import type {
	MemoryProjection,
	MemoryRegistryRow,
} from "@worker/infrastructure/sqlite/memory-projection";
import {
	memoryProjects,
	memoryRecallSessions,
	memoryRecallWindow,
	meta,
	revokedGrants,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, count, eq, gt, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/**
 * Registry rows that recall reads per scope: the pilot capacity of active records per scope. The
 * bound project and general memory together stay at 256 rows, the bound of the recall spec.
 */
const RECALL_SCOPE_ROWS = MEMORY_CAPTURE_LIMITS.activePerScope;

/** Length of the sliding recall window of one grant, in milliseconds. */
const RECALL_WINDOW_MS = 60_000;

// The application layer defines the reply shape of the gateway.
export type { MemoryRecallReply };

/**
 * Admission input of one recall: the session key, the host turn, the recall kind, and whether
 * the per-turn limits apply.
 */
type RecallAdmissionInput = Readonly<{
	session: string;
	turn: number;
	kind: MemoryRecallKind;
	turnLimits: boolean;
}>;

/**
 * Session key of the memory MCP endpoint for one UTC hour, for example `mcp:2026-12-13T12`. The
 * `:` is outside the host session alphabet, so a host session never shares this key.
 */
export function memoryMcpSession(now: number): string {
	return `mcp:${new Date(now).toISOString().slice(0, 13)}`;
}

/** Literal recall store of one Vault. */
export class SqliteMemoryRecall {
	/** Drizzle view of the Vault storage. */
	private readonly db;

	/**
	 * Bind the store to one Vault storage. It creates no table and writes nothing until a recall
	 * runs.
	 *
	 * @param storage - Vault storage. The store writes only the recall count tables.
	 * @param ports - The memory projection (flag, registry reads, coverage), the clock in Unix
	 *   milliseconds, and the in-flight slots of the Vault. Without `inFlight`, the store uses its
	 *   own slots.
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly ports: {
			projection: MemoryProjection;
			now: () => number;
			inFlight?: MemoryInFlight;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
		this.inFlight = ports.inFlight ?? new MemoryInFlight();
	}

	/** In-flight slots of the Vault. A recall holds one read slot while it runs. */
	private readonly inFlight: MemoryInFlight;

	/**
	 * Run one recall of `POST /memory/v1/recall`. A request with `budget_ms` is automatic, one
	 * without it is deliberate, and the per-turn limits apply.
	 *
	 * @param context - Provider-verified memory identity.
	 * @param request - Parsed recall request.
	 * @param recallEnabled - Whether the owner kill switch allows recall for the grant.
	 */
	recall(
		context: MemoryAuthorizationContext,
		request: MemoryRecallRequest,
		recallEnabled: boolean,
	): MemoryRecallReply {
		return this.run(context, request.query, recallEnabled, {
			session: request.session,
			turn: request.turn,
			kind: request.budget_ms === undefined ? "deliberate" : "automatic",
			turnLimits: true,
		});
	}

	/**
	 * Run one `memory_recall` call of the memory MCP endpoint. It is deliberate, in the session
	 * {@link memoryMcpSession} of the current UTC hour, without per-turn limits.
	 */
	recallForMcp(
		context: MemoryAuthorizationContext,
		query: string,
		recallEnabled: boolean,
	): MemoryRecallReply {
		return this.run(context, query, recallEnabled, {
			session: memoryMcpSession(this.ports.now()),
			turn: 0,
			kind: "deliberate",
			turnLimits: false,
		});
	}

	/**
	 * Body of both entry points in one transaction. Order: authority, the memory flag, the project
	 * label and the vault epoch, one in-flight read slot, admission and counts, then the registry
	 * reads and the ranking.
	 * Every refusal comes before the count writes, so a refusal writes nothing.
	 */
	private run(
		context: MemoryAuthorizationContext,
		query: string,
		recallEnabled: boolean,
		admission: RecallAdmissionInput,
	): MemoryRecallReply {
		const slot: { release?: () => void } = {};
		try {
			return this.runInTransaction(
				context,
				query,
				recallEnabled,
				admission,
				slot,
			);
		} finally {
			slot.release?.();
		}
	}

	/**
	 * Transaction of {@link run}. It stores the release of the read slot in `slot`, so the caller
	 * frees the slot after the transaction ends.
	 */
	private runInTransaction(
		context: MemoryAuthorizationContext,
		query: string,
		recallEnabled: boolean,
		admission: RecallAdmissionInput,
		slot: { release?: () => void },
	): MemoryRecallReply {
		return this.db.transaction((tx) => {
			const authority = decideMemoryRecallAuthority({
				revoked:
					tx
						.select({ grantId: revokedGrants.grantId })
						.from(revokedGrants)
						.where(eq(revokedGrants.grantId, context.grant_id))
						.all().length > 0,
				grant: readMemoryGrantSnapshot(this.storage, context),
				tokenScopes: context.scopes,
				recallEnabled,
			});
			if (!authority.ok) return memoryFailureReply(authority.code);
			if (!this.ports.projection.canProject)
				return memoryFailureReply("memory_disabled");
			const projectId = authority.projectId;
			const label = tx
				.select({ displayPath: memoryProjects.displayPath })
				.from(memoryProjects)
				.where(eq(memoryProjects.projectId, projectId))
				.all()[0]?.displayPath;
			const epoch = tx
				.select({ value: meta.value })
				.from(meta)
				.where(eq(meta.key, "epoch"))
				.all()[0]?.value;
			if (label === undefined || epoch === undefined)
				return memoryFailureReply("unbound");
			const release = this.inFlight.tryAcquire("read");
			if (release === null) return memoryFailureReply("admission_limited");
			slot.release = release;
			if (!this.admit(tx, context.grant_id, admission))
				return memoryFailureReply("capped");
			const candidates = [
				...this.ports.projection
					.currentRegistry(tx, projectId, RECALL_SCOPE_ROWS)
					.map((row) => candidate(row, "project", label)),
				...this.ports.projection
					.currentRegistry(tx, MEMORY_GENERAL_SCOPE, RECALL_SCOPE_ROWS)
					.map((row) => candidate(row, "general", MEMORY_GENERAL_SCOPE)),
			];
			const ranked = rankMemoryRecall(memoryQueryTerms(query), candidates);
			const body: MemoryRecallResult = {
				epoch,
				snippets: ranked.map(memoryRecallSnippet),
				coverage: this.ports.projection.needsReconcile(tx)
					? "partial"
					: "complete",
				semantic_coverage: "disabled",
			};
			return { status: 200, body };
		});
	}

	/**
	 * Decide the admission of one recall and, when admitted, store the new session counts and one
	 * window row. A window row of exactly 60,000 ms ago or older is outside the window. Only an
	 * admitted recall prunes the grant's old window rows, so a refusal writes nothing. Returns
	 * whether the recall is admitted.
	 */
	private admit(
		tx: VaultTransaction,
		grantId: string,
		input: RecallAdmissionInput,
	): boolean {
		const now = this.ports.now();
		const recent =
			tx
				.select({ n: count() })
				.from(memoryRecallWindow)
				.where(
					and(
						eq(memoryRecallWindow.grantId, grantId),
						gt(memoryRecallWindow.at, now - RECALL_WINDOW_MS),
					),
				)
				.all()[0]?.n ?? 0;
		const stored = tx
			.select()
			.from(memoryRecallSessions)
			.where(
				and(
					eq(memoryRecallSessions.grantId, grantId),
					eq(memoryRecallSessions.sessionId, input.session),
				),
			)
			.all()[0];
		const decision = decideMemoryRecallAdmission({
			kind: input.kind,
			turn: input.turn,
			session: {
				turn: stored?.turn ?? 0,
				automatic: stored?.turnAutomatic ?? 0,
				deliberate: stored?.turnDeliberate ?? 0,
				total: stored?.total ?? 0,
			},
			grantRecent: recent,
			turnLimits: input.turnLimits,
		});
		if (!decision.ok) return false;
		const values = {
			turn: decision.next.turn,
			turnAutomatic: decision.next.automatic,
			turnDeliberate: decision.next.deliberate,
			total: decision.next.total,
			updatedAt: now,
		};
		tx.insert(memoryRecallSessions)
			.values({ grantId, sessionId: input.session, ...values })
			.onConflictDoUpdate({
				target: [memoryRecallSessions.grantId, memoryRecallSessions.sessionId],
				set: values,
			})
			.run();
		tx.delete(memoryRecallWindow)
			.where(
				and(
					eq(memoryRecallWindow.grantId, grantId),
					lte(memoryRecallWindow.at, now - RECALL_WINDOW_MS),
				),
			)
			.run();
		tx.insert(memoryRecallWindow).values({ grantId, at: now }).run();
		return true;
	}
}

/** Map one registry row of an authorized scope to a ranking candidate. */
function candidate(
	row: MemoryRegistryRow,
	scope: "project" | "general",
	scopeLabel: string,
): MemoryRecallCandidate {
	return {
		memoryId: row.memoryId,
		scope,
		scopeLabel,
		epoch: row.epoch,
		rev: row.rev,
		condition: row.condition,
		conclusion: row.conclusion,
	};
}
