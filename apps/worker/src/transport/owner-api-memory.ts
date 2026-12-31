/**
 * Memory routes of the owner console API: the administration state, the seven owner actions, the
 * records of one scope with their deletion, and the staged imports with their publication. The
 * guards are those of `owner-api.ts`. Every route answers `404` while memory is off.
 *
 * Record text and staged text leave the Worker only in these JSON bodies. The application shows
 * them as text nodes. Note paths and note text of vault changes leave the Worker in the activity
 * routes of `owner-api.ts`.
 * @packageDocumentation
 */
import {
	MEMORY_RECORD_SELECTION_MAX,
	MEMORY_SEMANTIC_BUDGET_MAX,
	type MemoryImportSelection,
	MemoryImportSelectionSchema,
	type MemoryOwnerAction,
	type MemorySemanticBudget,
	OWNER_API_PREFIX,
	type OwnerApiErrorCode,
	OwnerApiImportResultSchema,
	OwnerApiMemoryActionRequestSchema,
	OwnerApiMemoryActionResultSchema,
	OwnerApiMemoryImportSchema,
	OwnerApiMemoryRecordsSchema,
	OwnerApiMemorySchema,
	OwnerApiRecordSelectionSchema,
	OwnerApiRecordsDeletedSchema,
} from "@vaultwire/protocol";
import {
	applyMemoryOwnerAction,
	type ImportOutcome,
	type ImportView,
	type MemoryAdminView,
	type MemoryClientRevocation,
	type MemoryDeletion,
	type MemoryDeletionOutcome,
	type MemoryOwnerGateway,
	type MemoryRecordEntry,
	type MemoryRecordsView,
} from "@worker/application/memory-owner";
import type { Env } from "@worker/env";
import {
	apiError,
	apiJson,
	apiRefusal,
	authorizeChange,
	authorizeRead,
	consumeCsrf,
	guarded,
	type OwnerApiCall,
	type OwnerApiContext,
	type OwnerApiRegistryResolver,
	readCsrf,
	readJsonBody,
} from "@worker/transport/owner-api";
import type { Hono } from "hono";

/** Owner memory operations of the API on the configured Vault. */
export interface OwnerApiMemoryGateway extends MemoryOwnerGateway {
	/** Read the administration facts in one transaction. `null` when the subject is not the owner. */
	readMemoryAdminView(ownerSubject: string): Promise<MemoryAdminView | null>;
	/** Run the provider cleanup of a client that the Vault already revoked. */
	cleanupRevokedGrants(revocation: MemoryClientRevocation): Promise<void>;
	/**
	 * Read the current records of one scope, a project ID or `general`. `null` for an unknown scope
	 * or when the subject is not the owner.
	 */
	readMemoryRecords(
		ownerSubject: string,
		scope: string,
	): Promise<MemoryRecordsView | null>;
	/** Delete the selected records, all or none. It throws when the Vault rolled back. */
	deleteMemoryRecords(
		ownerSubject: string,
		request: MemoryDeletion,
	): Promise<MemoryDeletionOutcome>;
	/** A project ID requests the list. A selection requests a preview, or a publication with `publish`. */
	ownerMemoryImport(
		owner: string,
		input: string | MemoryImportSelection,
		publish: boolean,
	): Promise<ImportOutcome>;
}

/**
 * Resolve the owner memory operations of the configured Vault. Each one checks the owner subject
 * again in the Vault. `null` when the deployment disables memory.
 */
export type OwnerApiMemoryResolver = (
	env: Env,
	request: Request,
) => OwnerApiMemoryGateway | null;

/** Largest record selection body in bytes: 64 references of about 90 bytes each, with room. */
const RECORD_BODY_LIMIT = 16_384;
/** Largest import selection body in bytes: 25 items of about 80 bytes each, with room. */
const IMPORT_BODY_LIMIT = 8_192;

/**
 * Wait in milliseconds before a used confirmation reads the facts again. The second request of a
 * double click can read them before the first request changes them.
 */
export const REPEATED_CONFIRM_WAIT_MS = 300;

/** Status, code and message of each refusal of the memory routes. */
const REFUSALS = {
	invalid_action: [400, "The form is not valid."],
	invalid_budget: [
		400,
		`Write whole numbers from 0 through ${MEMORY_SEMANTIC_BUDGET_MAX}. The daily budget cannot exceed the monthly budget.`,
	],
	confirm_zero_required: [
		400,
		"Confirm the zero budget. Zero stops semantic recall and indexing.",
	],
	alias_gone: [404, "The alias is no longer active."],
	project_gone: [404, "The project no longer exists."],
	grant_gone: [404, "The grant is no longer live."],
	conflict_gone: [404, "The conflict is no longer open."],
	memory_state_unavailable: [404, "The memory state is not available."],
	project_in_use: [
		409,
		"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first. A project with memory records cannot be deleted yet.",
	],
	stale_revision: [412, "The memory state changed. Review it and try again."],
	invalid_selection: [
		400,
		`Select from 1 through ${MEMORY_RECORD_SELECTION_MAX} memories.`,
	],
	form_used: [
		403,
		"This form was already used or is too old, so it deleted nothing. Select the memories again.",
	],
	project_suspended: [
		409,
		"The project is suspended, so nothing was deleted. Resume the project to delete memories.",
	],
	records_changed: [
		412,
		"Some of these memories changed or are already deleted. The list shows the current memories.",
	],
	import_invalid: [
		400,
		"Select 1 to 25 items and confirm general memory separately.",
	],
	import_form_used: [403, "This form expired or was already used."],
	import_suspended: [409, "The project is suspended. Nothing changed."],
	import_changed: [
		412,
		"The selection changed, expired or was already processed. Review the current list.",
	],
} as const satisfies Partial<
	Record<OwnerApiErrorCode, readonly [number, string]>
>;

/** Build the response of one memory refusal. */
function refuse(code: keyof typeof REFUSALS): Response {
	const [status, message] = REFUSALS[code];
	return apiError(status, code, message);
}

/** Code of an absent target, per owner action. */
const GONE_CODES: Readonly<
	Record<MemoryOwnerAction["action"], keyof typeof REFUSALS>
> = {
	withdraw_alias: "alias_gone",
	set_project_state: "project_gone",
	delete_project: "project_gone",
	revoke_client: "grant_gone",
	set_grant_controls: "grant_gone",
	set_semantic_budget: "memory_state_unavailable",
	resolve_conflict: "conflict_gone",
};

/** Whether `next` stops semantic work that `current` allows. */
function stopsSemanticWork(
	current: MemorySemanticBudget,
	next: MemorySemanticBudget,
): boolean {
	const runs = current.daily_recalls > 0 && current.monthly_recalls > 0;
	return runs && (next.daily_recalls === 0 || next.monthly_recalls === 0);
}

/** Map one record of the Vault to its API shape. */
function recordBody(record: MemoryRecordEntry) {
	return {
		memory_id: record.memoryId,
		ledger_rev: record.ledgerRev,
		kind: record.kind,
		condition: record.condition,
		learning: record.learning,
		learned_at: record.learnedAt,
		writer: record.writer,
	};
}

/**
 * Cache rule of an answer that carries memory text or stored paths. `no-transform` stops an edge
 * feature that rewrites a body, for example an e-mail address in a learning.
 */
const TEXT_ANSWER = { "cache-control": "no-store, no-transform" } as const;

/** Build the response of one record view. `records` replaces the list for a preview. */
function recordsResponse(
	view: MemoryRecordsView,
	records: readonly MemoryRecordEntry[] = view.records,
): Response {
	return apiJson(
		OwnerApiMemoryRecordsSchema,
		{
			scope: view.scope,
			label: view.label,
			suspended: view.suspended,
			epoch: view.epoch,
			complete: view.complete,
			suppressed: view.suppressed,
			records: records.map(recordBody),
		},
		200,
		TEXT_ANSWER,
	);
}

/** Records of `view` that `selection` names, or `null` when one is absent or changed. */
function selectedRecords(
	view: MemoryRecordsView,
	selection: MemoryDeletion,
): MemoryRecordEntry[] | null {
	if (view.epoch !== selection.epoch) return null;
	const revisions = new Map(
		selection.items.map((item) => [item.memory_id, item.ledger_rev]),
	);
	const records = view.records.filter(
		(record) => revisions.get(record.memoryId) === record.ledgerRev,
	);
	return records.length === revisions.size ? records : null;
}

/** Build the response of one import view. */
function importResponse(view: ImportView): Response {
	return apiJson(
		OwnerApiMemoryImportSchema,
		{
			project: view.project,
			label: view.label,
			epoch: view.epoch,
			more: view.more,
			...(view.binding === undefined ? {} : { binding: view.binding }),
			items: view.items.map((item) => ({
				id: item.id,
				kind: item.kind,
				condition: item.condition,
				learning: item.learning,
				origin: item.origin,
				client: item.client,
				hint: item.hint,
				expires_at: item.expiresAt,
				...(item.choice === undefined ? {} : { choice: item.choice }),
			})),
		},
		200,
		TEXT_ANSWER,
	);
}

/** Build the response of one import refusal. It never repeats staged text or request values. */
function importRefusal(
	result: Extract<ImportOutcome, { code: string }>,
): Response {
	switch (result.code) {
		case "unavailable":
			return apiRefusal.unavailable();
		case "capacity":
			return apiError(
				507,
				"import_capacity",
				`Import stopped at the ${result.limit} limit. Nothing changed.`,
				result.limit,
			);
		case "not_found":
			return apiRefusal.notFound();
		case "suspended":
			return refuse("import_suspended");
		case "changed":
			return refuse("import_changed");
		case "invalid":
			return refuse("import_invalid");
	}
}

/** Resolve after {@link REPEATED_CONFIRM_WAIT_MS}. */
function waitForOpenConfirm(): Promise<void> {
	return new Promise((resolve) =>
		setTimeout(resolve, REPEATED_CONFIRM_WAIT_MS),
	);
}

/**
 * Register the memory routes of the API.
 *
 * - `GET /memory`: the administration facts of one transaction.
 * - `POST /memory/actions`: one owner action. `400 invalid_action`, `invalid_budget` or
 *   `confirm_zero_required`, `404` for an absent target, `409 project_in_use`,
 *   `412 stale_revision`.
 * - `GET /memory/records?scope=`, `POST /memory/records/preview` (the selected records again,
 *   no change), `POST /memory/records/delete`. `400 invalid_selection`, `403 form_used`,
 *   `409 project_suspended`, `412 records_changed`.
 * - `GET /memory/import?project=`, `POST /memory/import/preview`,
 *   `POST /memory/import/publish`. `400 import_invalid`, `403 import_form_used`,
 *   `409 import_suspended`, `412 import_changed`, `507 import_capacity`.
 *
 * A deletion or a publication with a used CSRF state changes nothing. It answers `412` when the
 * facts changed, which is normal after a double click, and `403` when they are still current.
 */
export function registerOwnerMemoryApiRoutes(
	app: Hono<{ Bindings: Env }>,
	registry: OwnerApiRegistryResolver,
	resolveMemory: OwnerApiMemoryResolver,
): void {
	/** Full path of one API route. */
	const path = (route: string) => `${OWNER_API_PREFIX}${route}`;

	/** Check the guards of a memory read. */
	const read = async (
		context: OwnerApiContext,
	): Promise<
		{ call: OwnerApiCall; memory: OwnerApiMemoryGateway } | Response
	> => {
		const call = await authorizeRead(context);
		if (call instanceof Response) return call;
		const memory = resolveMemory(call.env, call.request);
		return memory ? { call, memory } : apiRefusal.notFound();
	};

	/**
	 * Check the origin, the owner and the body of a memory change. `fresh` says whether the CSRF
	 * state was valid. It is consumed in both cases. Without `stateOptional`, an absent or
	 * malformed state header or browser cookie gets `400 invalid_form`. With it, that request
	 * continues with `fresh` false, and no route changes data with a state that is not fresh.
	 */
	const change = async (
		context: OwnerApiContext,
		limit?: number,
		stateOptional = false,
	): Promise<
		| {
				call: OwnerApiCall;
				memory: OwnerApiMemoryGateway;
				body: Record<string, unknown>;
				fresh: boolean;
		  }
		| Response
	> => {
		const call = await authorizeChange(context);
		if (call instanceof Response) return call;
		const memory = resolveMemory(call.env, call.request);
		if (!memory) return apiRefusal.notFound();
		const body = await readJsonBody(call.request, limit);
		if (!body) return apiRefusal.invalidForm();
		if (!stateOptional && !readCsrf(call.request))
			return apiRefusal.invalidForm();
		return { call, memory, body, fresh: await consumeCsrf(call, registry) };
	};

	app.get(
		path("/memory"),
		guarded(async (context) => {
			const begun = await read(context);
			if (begun instanceof Response) return begun;
			const view = await begun.memory.readMemoryAdminView(begun.call.owner);
			if (!view) return apiRefusal.unauthorized();
			return apiJson(
				OwnerApiMemorySchema,
				{
					state: view.state,
					imports: view.imports,
					issues: view.issues,
					budget_source: view.budgetSource,
					conflicts: view.conflicts.map((conflict) => ({
						conflict_id: conflict.conflictId,
						project_id: conflict.projectId,
						path: conflict.path,
						created_at: conflict.createdAt,
					})),
					quarantine: view.quarantine,
				},
				200,
				TEXT_ANSWER,
			);
		}),
	);

	app.post(
		path("/memory/actions"),
		guarded(async (context) => {
			const begun = await change(context);
			if (begun instanceof Response) return begun;
			const { call, memory, body, fresh } = begun;
			if (!fresh) return apiRefusal.csrfRejected();
			const parsed = OwnerApiMemoryActionRequestSchema.safeParse(body);
			if (!parsed.success) {
				const action = body.action as { action?: unknown } | null | undefined;
				return refuse(
					typeof action === "object" && action?.action === "set_semantic_budget"
						? "invalid_budget"
						: "invalid_action",
				);
			}
			const { action, confirm_zero: confirmZero } = parsed.data;
			if (action.action === "set_semantic_budget" && !confirmZero) {
				const state = await memory.readMemoryOwnerState(call.owner);
				if (state && stopsSemanticWork(state.budget, action.budget))
					return refuse("confirm_zero_required");
			}
			const outcome = await applyMemoryOwnerAction(
				memory,
				(revocation) => memory.cleanupRevokedGrants(revocation),
				call.owner,
				action,
			);
			if (outcome.ok)
				return apiJson(OwnerApiMemoryActionResultSchema, {
					owner_revision: outcome.ownerRevision,
				});
			switch (outcome.code) {
				case "stale_revision":
					return refuse("stale_revision");
				case "in_use":
					return refuse("project_in_use");
				case "not_found":
					return refuse(GONE_CODES[action.action]);
			}
		}),
	);

	app.get(
		path("/memory/records"),
		guarded(async (context) => {
			const begun = await read(context);
			if (begun instanceof Response) return begun;
			const view = await begun.memory.readMemoryRecords(
				begun.call.owner,
				context.req.query("scope") ?? "",
			);
			return view ? recordsResponse(view) : apiRefusal.notFound();
		}),
	);

	/**
	 * Register one record change. `accept` runs with a valid selection, a fresh CSRF state and an
	 * active project. With `repeatable`, a used state first gives an open deletion time to end.
	 */
	const recordChange = (
		route: string,
		repeatable: boolean,
		accept: (
			call: OwnerApiCall,
			memory: OwnerApiMemoryGateway,
			selection: MemoryDeletion,
			records: MemoryRecordEntry[],
			view: MemoryRecordsView,
		) => Promise<Response>,
	): void => {
		app.post(
			path(route),
			guarded(async (context) => {
				// An absent or malformed state or cookie is a state that is not fresh, as on the
				// retired record form. The answer then says what is true for the selection.
				const begun = await change(context, RECORD_BODY_LIMIT, true);
				if (begun instanceof Response) return begun;
				const { call, memory, body, fresh } = begun;
				const scope = typeof body.scope === "string" ? body.scope : "";
				let view = await memory.readMemoryRecords(call.owner, scope);
				if (!view) return apiRefusal.notFound();
				const parsed = OwnerApiRecordSelectionSchema.safeParse(body);
				if (!parsed.success) return refuse("invalid_selection");
				const selection: MemoryDeletion = parsed.data;
				if (!fresh && repeatable && selectedRecords(view, selection)) {
					await waitForOpenConfirm();
					view = (await memory.readMemoryRecords(call.owner, scope)) ?? view;
				}
				// This comes before the CSRF answer, so a repeated confirm says what is true now.
				const records = selectedRecords(view, selection);
				if (!records) return refuse("records_changed");
				if (!fresh) return refuse("form_used");
				if (view.suspended) return refuse("project_suspended");
				return accept(call, memory, selection, records, view);
			}),
		);
	};

	recordChange(
		"/memory/records/preview",
		false,
		async (_call, _memory, _selection, records, view) =>
			recordsResponse(view, records),
	);

	recordChange(
		"/memory/records/delete",
		true,
		async (call, memory, selection) => {
			const outcome = await memory.deleteMemoryRecords(call.owner, selection);
			if (outcome.ok)
				return apiJson(OwnerApiRecordsDeletedSchema, {
					deleted: outcome.deleted,
				});
			// Another write came between the read and the deletion.
			if (outcome.code === "not_found") return apiRefusal.notFound();
			return refuse(
				outcome.code === "suspended" ? "project_suspended" : "records_changed",
			);
		},
	);

	app.get(
		path("/memory/import"),
		guarded(async (context) => {
			const begun = await read(context);
			if (begun instanceof Response) return begun;
			const result = await begun.memory.ownerMemoryImport(
				begun.call.owner,
				context.req.query("project") ?? "",
				false,
			);
			if ("code" in result) return importRefusal(result);
			if (!("view" in result)) throw new Error("Invalid import result");
			return importResponse(result.view);
		}),
	);

	/** Register the preview or the publication of one import selection. */
	const importChange = (step: "preview" | "publish"): void => {
		app.post(
			path(`/memory/import/${step}`),
			guarded(async (context) => {
				const begun = await change(context, IMPORT_BODY_LIMIT);
				if (begun instanceof Response) return begun;
				const { call, memory, body, fresh } = begun;
				const parsed = MemoryImportSelectionSchema.safeParse(body);
				// Only a publication carries the digest of the preview.
				if (
					!parsed.success ||
					Boolean(parsed.data.binding) !== (step === "publish")
				)
					return importRefusal({ code: "invalid" });
				const selection = parsed.data;
				if (!fresh) {
					if (step === "publish") {
						await waitForOpenConfirm();
						const current = await memory.ownerMemoryImport(
							call.owner,
							selection,
							false,
						);
						if ("code" in current) return importRefusal(current);
						if ("view" in current && current.view.binding !== selection.binding)
							return importRefusal({ code: "changed" });
					}
					return refuse("import_form_used");
				}
				const result = await memory.ownerMemoryImport(
					call.owner,
					selection,
					step === "publish",
				);
				if ("code" in result) return importRefusal(result);
				return "counts" in result
					? apiJson(OwnerApiImportResultSchema, { counts: result.counts })
					: importResponse(result.view);
			}),
		);
	};
	importChange("preview");
	importChange("publish");
}
