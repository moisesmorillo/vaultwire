/**
 * Hybrid memory recall over the current-only registry (agent-memory spec, "Recall when needed").
 * A first transaction checks authority, admits and counts the recall and opens the semantic path.
 * The semantic search runs outside a transaction under a deadline. A second transaction reads the
 * authorized scope ranges and the epoch, joins and ranks, so every snippet carries the live ETag
 * of one snapshot. The contract is in `docs/api/memory-recall.md`.
 * @packageDocumentation
 */
import type {
	MemoryAuthorizationContext,
	MemoryBudgetUse,
	MemoryQueryTerm,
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
	joinMemorySemanticHits,
	MEMORY_SEMANTIC_MIN_DEADLINE_MS,
	type MemoryNamespaceHits,
	type MemoryRecallCandidate,
	type MemoryRecallKind,
	memoryRecallDeadline,
	memoryRecallSnippet,
	packHostRecalls,
	rankMemoryRecall,
	unpackHostRecalls,
} from "@worker/application/memory-recall";
import type {
	MemorySemanticPorts,
	MemoryVectorHit,
} from "@worker/application/memory-semantic";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { readMemoryGrantSnapshot } from "@worker/infrastructure/sqlite/memory";
import { MEMORY_CAPTURE_LIMITS } from "@worker/infrastructure/sqlite/memory-capture";
import {
	coversLocalVectors,
	searchLocalVectors,
} from "@worker/infrastructure/sqlite/memory-local-vectors";
import {
	isMemoryVectorEligible,
	MEMORY_MODEL_GENERATION,
	type MemoryProjection,
	type MemoryRegistryRow,
} from "@worker/infrastructure/sqlite/memory-projection";
import {
	type MemoryCallRisk,
	SqliteMemoryExternalCalls,
	SqliteMemorySemanticBudget,
} from "@worker/infrastructure/sqlite/memory-semantic";
import {
	memoryGrantControls,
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

/** Plan of one admitted recall between its two transactions. */
type RecallPlan = Readonly<{
	projectId: string;
	label: string;
	terms: MemoryQueryTerm[];
	/** Kind of the recall. It sets how many matched words the ranking needs. */
	kind: MemoryRecallKind;
	/** Semantic coverage when the path does not start, or the started search. */
	semantic:
		| { kind: "skipped"; coverage: "disabled" | "unavailable" }
		| {
				kind: "started";
				embedCallId: string;
				text: string;
				deadlineMs: number;
		  };
}>;

/**
 * Local search of one scope: the hits, best first, and whether the local vectors are `complete`.
 * The index can add nothing to a complete scope, so recall makes no index query for it.
 */
type LocalSearch = Readonly<{
	hits: readonly MemoryVectorHit[];
	complete: boolean;
}>;

/** Local searches of both authorized scopes. */
type LocalSearches = Readonly<{ project: LocalSearch; general: LocalSearch }>;

/** Local search without a result. Recall then asks the index. */
const NO_LOCAL_SEARCH: LocalSearch = { hits: [], complete: false };

/**
 * Outcome of the semantic search: the index hits per namespace and the local searches, or `null`
 * when the query embedding was not in time. The index hits of a complete local scope are an empty
 * list without a query, because that scope is answered.
 */
type SemanticOutcome = Readonly<{
	index: MemoryNamespaceHits;
	local: LocalSearches;
}> | null;

/** Hybrid recall store of one Vault: literal recall plus the optional semantic path. */
export class SqliteMemoryRecall {
	/** Drizzle view of the Vault storage. */
	private readonly db;

	/** In-flight slots of the Vault. A recall holds one read slot while it runs. */
	private readonly inFlight: MemoryInFlight;

	/** Semantic budget of the Vault. */
	private readonly budget: SqliteMemorySemanticBudget;

	/** External-call ledger of this Vault instance. */
	private readonly calls: SqliteMemoryExternalCalls;

	/**
	 * Bind the store to one Vault storage. It creates no table and writes nothing until a recall
	 * runs.
	 *
	 * @param storage - Vault storage. The store writes the recall count tables, the semantic use
	 *   and the external-call ledger.
	 * @param ports - The memory projection (flag, registry reads, coverage), the clock in Unix
	 *   milliseconds, the in-flight slots of the Vault (own slots without it), the semantic ports
	 *   (`null` or absent turns the semantic path off), the ID of this Vault instance for the
	 *   external-call ledger, and the calls at risk that the Vault shares with its indexer (own
	 *   count without it).
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly ports: {
			projection: MemoryProjection;
			now: () => number;
			inFlight?: MemoryInFlight;
			semantic?: MemorySemanticPorts | null;
			instanceId?: string;
			callRisk?: MemoryCallRisk;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
		this.inFlight = ports.inFlight ?? new MemoryInFlight();
		this.budget = new SqliteMemorySemanticBudget({ now: ports.now });
		this.calls = new SqliteMemoryExternalCalls({
			now: ports.now,
			instanceId: ports.instanceId ?? crypto.randomUUID(),
			risk: ports.callRisk,
		});
	}

	/**
	 * Semantic budget use of the current UTC day and month and the recovery reserve, for the owner
	 * console. It reads in its own transaction and writes nothing.
	 */
	semanticBudgetUse(): MemoryBudgetUse {
		return this.db.transaction((tx) => this.budget.use(tx));
	}

	/**
	 * Run one recall of `POST /memory/v1/recall`. A request with `kind` is a work recall, one with
	 * `budget_ms` is automatic, and every other one is deliberate. The per-turn limits apply. The
	 * deadline of the semantic path is {@link memoryRecallDeadline} of `budget_ms`.
	 *
	 * @param context - Provider-verified memory identity.
	 * @param request - Parsed recall request.
	 * @param recallEnabled - Whether the owner kill switch allows recall for the grant.
	 */
	recall(
		context: MemoryAuthorizationContext,
		request: MemoryRecallRequest,
		recallEnabled: boolean,
	): Promise<MemoryRecallReply> {
		return this.run(
			context,
			request.query,
			recallEnabled,
			{
				session: request.session,
				turn: request.turn,
				kind:
					request.kind ??
					(request.budget_ms === undefined ? "deliberate" : "automatic"),
				turnLimits: true,
			},
			memoryRecallDeadline(request.budget_ms),
		);
	}

	/**
	 * Run one `memory_recall` call of the memory MCP endpoint. It is deliberate, in the session
	 * {@link memoryMcpSession} of the current UTC hour, without per-turn limits, with the 550 ms
	 * deadline.
	 */
	recallForMcp(
		context: MemoryAuthorizationContext,
		query: string,
		recallEnabled: boolean,
	): Promise<MemoryRecallReply> {
		return this.run(
			context,
			query,
			recallEnabled,
			{
				session: memoryMcpSession(this.ports.now()),
				turn: 0,
				kind: "deliberate",
				turnLimits: false,
			},
			memoryRecallDeadline(undefined),
		);
	}

	/**
	 * Body of both entry points. Transaction A checks authority, the memory flag, the project
	 * label and the vault epoch, takes one in-flight read slot, admits and counts the recall, and
	 * opens the semantic path when it may start. Every refusal comes before the count writes. The
	 * semantic search then runs outside a transaction, under the deadline. Transaction B checks
	 * authority again, reads the registry ranges again, joins the semantic hits and ranks, so every
	 * snippet carries the live ETag of one snapshot. The read slot is free again at the end.
	 */
	private async run(
		context: MemoryAuthorizationContext,
		query: string,
		recallEnabled: boolean,
		admission: RecallAdmissionInput,
		deadlineMs: number,
	): Promise<MemoryRecallReply> {
		const slot: RecallSlots = {};
		try {
			const opened = this.db.transaction((tx) =>
				this.openRecall(
					tx,
					context,
					query,
					recallEnabled,
					admission,
					deadlineMs,
					slot,
				),
			);
			if ("reply" in opened) return opened.reply;
			const outcome =
				opened.plan.semantic.kind === "started"
					? await this.searchSemantic(opened.plan)
					: null;
			return this.db.transaction((tx) =>
				this.finishRecall(tx, context, recallEnabled, opened.plan, outcome),
			);
		} finally {
			slot.release?.();
			slot.releaseRisk?.();
		}
	}

	/**
	 * Transaction A of {@link run}. Returns a refusal, or the plan of an admitted recall. It stores
	 * the release of the read slot in `slot`.
	 */
	private openRecall(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		query: string,
		recallEnabled: boolean,
		admission: RecallAdmissionInput,
		deadlineMs: number,
		slot: RecallSlots,
	): { reply: MemoryRecallReply } | { plan: RecallPlan } {
		const authority = this.authorize(tx, context, recallEnabled);
		if (!authority.ok) return { reply: memoryFailureReply(authority.code) };
		if (!this.ports.projection.canProject)
			return { reply: memoryFailureReply("memory_disabled") };
		const projectId = authority.projectId;
		const label = this.projectLabel(tx, projectId);
		if (label === undefined || this.epoch(tx) === undefined)
			return { reply: memoryFailureReply("unbound") };
		const release = this.inFlight.tryAcquire("read");
		if (release === null)
			return { reply: memoryFailureReply("admission_limited") };
		slot.release = release;
		if (!this.admit(tx, context.grant_id, admission))
			return { reply: memoryFailureReply("capped") };
		const terms = memoryQueryTerms(query);
		return {
			plan: {
				projectId,
				label,
				terms,
				kind: admission.kind,
				semantic: this.openSemantic(tx, terms, deadlineMs, slot),
			},
		};
	}

	/**
	 * Decide whether the semantic path starts, inside transaction A. It needs the semantic ports,
	 * at least one query term, a deadline of at least 150 ms, room in the external-call ledger and
	 * a budget reservation. On start it records the embedding call before the call runs.
	 */
	private openSemantic(
		tx: VaultTransaction,
		terms: readonly MemoryQueryTerm[],
		deadlineMs: number,
		slot: RecallSlots,
	): RecallPlan["semantic"] {
		if (!this.ports.semantic) return { kind: "skipped", coverage: "disabled" };
		if (terms.length === 0 || deadlineMs < MEMORY_SEMANTIC_MIN_DEADLINE_MS)
			return { kind: "skipped", coverage: "unavailable" };
		const releaseRisk = this.calls.reserve(tx, RECALL_AT_RISK_CALLS);
		if (!releaseRisk) return { kind: "skipped", coverage: "unavailable" };
		slot.releaseRisk = releaseRisk;
		const gate = this.budget.reserveRecall(tx);
		if (gate !== "reserved") {
			releaseRisk();
			return {
				kind: "skipped",
				coverage: gate === "disabled" ? "disabled" : "unavailable",
			};
		}
		return {
			kind: "started",
			embedCallId: this.calls.start(tx, "embed"),
			text: terms.map((term) => term.text).join(" "),
			deadlineMs,
		};
	}

	/**
	 * Run the semantic search outside a transaction: one embedding, then the local vectors, then
	 * one index query for each scope whose local vectors are not complete, in parallel. All of it
	 * is under one deadline timer. With two complete scopes, the embedding is the only wait. A call
	 * that settles deletes its ledger row, in time or late. At the deadline, every call still open
	 * becomes `unconfirmed`. Returns the local searches and the hits of the namespaces that answered
	 * in time, or `null` when the embedding failed or was late.
	 */
	private async searchSemantic(plan: RecallPlan): Promise<SemanticOutcome> {
		if (plan.semantic.kind !== "started" || !this.ports.semantic) return null;
		const { embedder, index } = this.ports.semantic;
		const deadline = deadlineTimer(plan.semantic.deadlineMs);
		try {
			const embedding = await this.raceCall(
				plan.semantic.embedCallId,
				embedder.embed([plan.semantic.text]),
				deadline.reached,
			);
			const vector =
				embedding.state === "done" ? embedding.value[0] : undefined;
			if (vector === undefined) return null;
			const local = this.searchLocal(plan.projectId, vector);
			const callIds = this.startQueries([local.project, local.general]);
			/** Index hits of one namespace. No call ID means a complete scope, and no query. */
			const query = async (namespace: string, callId: string | null) => {
				if (callId === null) return [];
				const answer = await this.raceCall(
					callId,
					index.query(vector, { namespace, topK: SEMANTIC_TOP_K }),
					deadline.reached,
				);
				return answer.state === "done" ? answer.value : null;
			};
			const [project, general] = await Promise.all([
				query(plan.projectId, callIds[0] ?? null),
				query(MEMORY_GENERAL_SCOPE, callIds[1] ?? null),
			]);
			return { index: { project, general }, local };
		} finally {
			deadline.clear();
		}
	}

	/**
	 * Record one query call for each local search that is not complete, and count its dimensions,
	 * in one transaction before the calls start. Returns the call IDs in input order, with `null`
	 * for a complete search. Without an open search it writes nothing.
	 */
	private startQueries(searches: readonly LocalSearch[]): (string | null)[] {
		const open = searches.filter((search) => !search.complete).length;
		if (open === 0) return searches.map(() => null);
		return this.db.transaction((tx) => {
			this.budget.countQueries(tx, open);
			return searches.map((search) =>
				search.complete ? null : this.calls.start(tx, "query"),
			);
		});
	}

	/**
	 * Compare the query vector with the local vectors of the bound project and of general memory,
	 * at most 128 rows each, in one read transaction. The final transaction checks each hit
	 * against the live registry. A scope is complete when each registry row that recall reads has
	 * the vector of its live revision. A row that the eligibility policy keeps out of the index
	 * counts as complete, because it never gets a vector. A storage failure is logged and gives no
	 * local hit and no complete scope, so recall continues with the index and the literal results.
	 */
	private searchLocal(
		projectId: string,
		vector: readonly number[],
	): LocalSearches {
		try {
			return this.db.transaction((tx) => {
				const epoch = this.epoch(tx);
				/** Search of one scope in the current epoch. */
				const search = (scope: string): LocalSearch => {
					if (epoch === undefined) return NO_LOCAL_SEARCH;
					const options = {
						scope,
						epoch,
						modelGeneration: MEMORY_MODEL_GENERATION,
					};
					return {
						hits: searchLocalVectors(tx, vector, {
							...options,
							topK: SEMANTIC_TOP_K,
						}),
						complete: coversLocalVectors(
							tx,
							options,
							this.ports.projection.currentRegistry(
								tx,
								scope,
								RECALL_SCOPE_ROWS,
							),
							(row) => isMemoryVectorEligible(row.condition, row.conclusion),
						),
					};
				};
				return {
					project: search(projectId),
					general: search(MEMORY_GENERAL_SCOPE),
				};
			});
		} catch {
			console.warn("memory local vector search failed");
			return { project: NO_LOCAL_SEARCH, general: NO_LOCAL_SEARCH };
		}
	}

	/**
	 * Wait for one recorded external call until it settles or the deadline comes. A settle deletes
	 * the ledger row, also after the deadline. At the deadline the row becomes `unconfirmed`, and
	 * the call keeps running because the bindings take no cancel signal.
	 */
	private async raceCall<T>(
		callId: string,
		call: Promise<T>,
		reached: Promise<void>,
	): Promise<{ state: "done"; value: T } | { state: "failed" | "late" }> {
		const settled = call.then(
			(value) => ({ state: "done" as const, value }),
			() => ({ state: "failed" as const }),
		);
		void settled.then(() =>
			this.inLedger((tx) => this.calls.settle(tx, callId)),
		);
		const outcome = await Promise.race([
			settled,
			reached.then(() => ({ state: "late" as const })),
		]);
		if (outcome.state === "late")
			this.inLedger((tx) => this.calls.abandon(tx, [callId]));
		return outcome;
	}

	/** Run one ledger change in its own transaction. A failure leaves the row for the sweep. */
	private inLedger(change: (tx: VaultTransaction) => void): void {
		try {
			this.db.transaction(change);
		} catch {
			// The row stays. A later settle, or the older-instance grace time, removes it.
		}
	}

	/**
	 * Transaction B of {@link run}. Checks authority again, reads both registry ranges, joins the
	 * semantic hits, ranks and builds the result. A refusal returns no snippet.
	 */
	private finishRecall(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		recallEnabled: boolean,
		plan: RecallPlan,
		outcome: SemanticOutcome,
	): MemoryRecallReply {
		const authority = this.authorize(tx, context, recallEnabled);
		if (!authority.ok) return memoryFailureReply(authority.code);
		if (authority.projectId !== plan.projectId)
			return memoryFailureReply("binding_mismatch");
		const epoch = this.epoch(tx);
		if (epoch === undefined) return memoryFailureReply("unbound");
		const candidates = [
			...this.ports.projection
				.currentRegistry(tx, plan.projectId, RECALL_SCOPE_ROWS)
				.map((row) => candidate(row, "project", plan.label)),
			...this.ports.projection
				.currentRegistry(tx, MEMORY_GENERAL_SCOPE, RECALL_SCOPE_ROWS)
				.map((row) => candidate(row, "general", MEMORY_GENERAL_SCOPE)),
		];
		const semanticIds = outcome
			? joinMemorySemanticHits(plan.terms, candidates, {
					project: [
						...(outcome.index.project ?? []),
						...outcome.local.project.hits,
					],
					general: [
						...(outcome.index.general ?? []),
						...outcome.local.general.hits,
					],
				})
			: [];
		const ranked = rankMemoryRecall(
			plan.terms,
			candidates,
			semanticIds,
			plan.kind,
		);
		const body: MemoryRecallResult = {
			epoch,
			snippets: ranked.map(memoryRecallSnippet),
			coverage: this.ports.projection.needsReconcile(tx)
				? "partial"
				: "complete",
			semantic_coverage:
				plan.semantic.kind === "skipped"
					? plan.semantic.coverage
					: semanticCoverage(outcome?.index ?? null),
		};
		return { status: 200, body };
	}

	/**
	 * Recall authority of the caller in the open transaction. The owner recall switch counts only
	 * when both `recallEnabled` (read by the Vault at the start) and the stored grant control allow
	 * recall. Transaction B calls this again, so a switch turned off during the semantic wait
	 * refuses the recall.
	 */
	private authorize(
		tx: VaultTransaction,
		context: MemoryAuthorizationContext,
		recallEnabled: boolean,
	) {
		const switchOn =
			tx
				.select({ on: memoryGrantControls.recallEnabled })
				.from(memoryGrantControls)
				.where(eq(memoryGrantControls.grantId, context.grant_id))
				.all()[0]?.on !== 0;
		return decideMemoryRecallAuthority({
			revoked:
				tx
					.select({ grantId: revokedGrants.grantId })
					.from(revokedGrants)
					.where(eq(revokedGrants.grantId, context.grant_id))
					.all().length > 0,
			grant: readMemoryGrantSnapshot(this.storage, context),
			tokenScopes: context.scopes,
			recallEnabled: recallEnabled && switchOn,
		});
	}

	/** Display label of one project, or `undefined` when the project row is gone. */
	private projectLabel(
		tx: VaultTransaction,
		projectId: string,
	): string | undefined {
		return tx
			.select({ displayPath: memoryProjects.displayPath })
			.from(memoryProjects)
			.where(eq(memoryProjects.projectId, projectId))
			.all()[0]?.displayPath;
	}

	/** Current vault epoch, or `undefined` when the metadata row is gone. */
	private epoch(tx: VaultTransaction): string | undefined {
		return tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "epoch"))
			.all()[0]?.value;
	}

	/**
	 * Decide the admission of one recall and, when admitted, store the new session counts and one
	 * window row. The row keeps the used places in `total`, the start of their time in `updated_at`,
	 * and the automatic and work recalls of the turn in `turn_automatic`. A window row of exactly
	 * 60,000 ms ago or older is outside the window. Only an admitted recall prunes the grant's old
	 * window rows, so a refusal writes nothing. Returns whether the recall is admitted.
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
				...unpackHostRecalls(stored?.turnAutomatic ?? 0),
				deliberate: stored?.turnDeliberate ?? 0,
				used: stored?.total ?? 0,
				since: stored?.updatedAt ?? now,
			},
			grantRecent: recent,
			turnLimits: input.turnLimits,
			now,
		});
		if (!decision.ok) return false;
		const values = {
			turn: decision.next.turn,
			turnAutomatic: packHostRecalls(decision.next),
			turnDeliberate: decision.next.deliberate,
			total: decision.next.used,
			updatedAt: decision.next.since,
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

/**
 * Hits per namespace query and per local scope search. The join drops hits that do not match a
 * live row.
 */
const SEMANTIC_TOP_K = 8;

/**
 * Most calls that one semantic recall can leave `unconfirmed`: a late embedding stops the
 * recall before the queries, so the worst case is the two namespace queries. A recall with
 * complete local scopes makes fewer, but the recall knows that only after the embedding.
 */
const RECALL_AT_RISK_CALLS = 2;

/**
 * Releases that one recall holds until it ends: its in-flight read slot and its calls at risk.
 * The calls at risk are released after the semantic search marked its late calls `unconfirmed`.
 */
type RecallSlots = { release?: () => void; releaseRisk?: () => void };

/**
 * One deadline timer: `reached` resolves after `ms` milliseconds. `clear` stops the timer, so a
 * finished recall leaves no pending timer.
 */
function deadlineTimer(ms: number): {
	reached: Promise<void>;
	clear: () => void;
} {
	let handle: ReturnType<typeof setTimeout> | undefined;
	const reached = new Promise<void>((resolve) => {
		handle = setTimeout(resolve, ms);
	});
	return { reached, clear: () => clearTimeout(handle) };
}

/**
 * Semantic coverage of a started search: `complete` when both scopes are answered, `project_only`
 * or `general_only` when one is, else `unavailable`. A scope is answered when its local vectors are
 * complete or its index query came in time. The local hits of a scope that is not complete do not
 * count, so a result with `unavailable` can hold a semantic snippet.
 */
function semanticCoverage(
	outcome: MemoryNamespaceHits | null,
): MemoryRecallResult["semantic_coverage"] {
	if (outcome === null) return "unavailable";
	if (outcome.project && outcome.general) return "complete";
	if (outcome.project) return "project_only";
	if (outcome.general) return "general_only";
	return "unavailable";
}
