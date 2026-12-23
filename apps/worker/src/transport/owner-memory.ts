/**
 * Routes of the owner memory page `/owner/memory`, behind Cloudflare Access. Each form becomes one
 * owner action at the owner revision that the page showed. The Vault checks that revision in the
 * transaction of the change.
 * @packageDocumentation
 */
import {
	type MemoryOwnerAction,
	MemoryOwnerActionSchema,
	type MemorySemanticBudget,
} from "@vaultwire/protocol";
import {
	type ClientRegistryGateway,
	consumeOwnerCsrf,
	storeOwnerCsrf,
} from "@worker/application/clients";
import {
	applyMemoryOwnerAction,
	type MemoryAdminView,
	type MemoryClientRevocation,
	type MemoryOwnerGateway,
} from "@worker/application/memory-owner";
import type { Env } from "@worker/env";
import { verifyOwnerAccess } from "@worker/infrastructure/auth/access";
import {
	isCanonicalOwnerOrigin,
	isSameOrigin,
	isUuid,
	noStoreText,
	OWNER_BROWSER_COOKIE,
	OWNER_STATE_TTL_MS,
	ownerServiceMetadata,
	readCookie,
	readForm,
} from "@worker/transport/owner-http";
import {
	type OwnerImportGateway,
	registerOwnerImportRoutes,
} from "@worker/transport/owner-memory-import";
import {
	type OwnerMemoryRecordsGateway,
	registerOwnerMemoryRecordRoutes,
} from "@worker/transport/owner-memory-records";
import {
	BUDGET_VALUES_MESSAGE,
	renderMemoryPage,
} from "@worker/transport/owner-pages/memory";
import type { Hono } from "hono";

/** Owner memory operations of the page on the configured Vault. */
export interface OwnerMemoryPageGateway
	extends MemoryOwnerGateway,
		OwnerImportGateway,
		OwnerMemoryRecordsGateway {
	/** Read the page facts in one transaction. `null` when the subject is not the owner. */
	readMemoryAdminView(ownerSubject: string): Promise<MemoryAdminView | null>;
	/** Run the provider cleanup of a client that the Vault already revoked. */
	cleanupRevokedGrants(revocation: MemoryClientRevocation): Promise<void>;
}

/**
 * Resolve the owner memory operations of the configured Vault. Each one checks the owner
 * subject again in the Vault. `null` when the deployment disables memory.
 */
export type OwnerMemoryResolver = (
	env: Env,
	request: Request,
) => OwnerMemoryPageGateway | null;

/** Message after another change moved the owner revision. */
const STALE_MESSAGE = "The memory state changed. Review it and try again.";
/** Message for a form with a missing or malformed field. */
const INVALID_MESSAGE = "The form is not valid.";
/** Message for a budget that stops semantic work without the confirmation box. */
const CONFIRM_ZERO_MESSAGE =
	"Confirm the zero budget. Zero stops semantic recall and indexing.";
/** Message for a project deletion that the Vault refused. */
const IN_USE_MESSAGE =
	"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first. A project with memory records cannot be deleted yet.";

/** Message of an absent target, per owner action. */
const GONE_MESSAGES: Readonly<Record<MemoryOwnerAction["action"], string>> = {
	withdraw_alias: "The alias is no longer active.",
	set_project_state: "The project no longer exists.",
	delete_project: "The project no longer exists.",
	revoke_client: "The grant is no longer live.",
	set_grant_controls: "The grant is no longer live.",
	set_semantic_budget: "The memory state is not available.",
	resolve_conflict: "The conflict is no longer open.",
};

/** Submitted text fields of one form. An absent field is `undefined`. */
type FormFields = Partial<Record<string, string>>;

/** One form route of the page. */
interface MemoryForm {
	/** Route path. `:projectId` is the only path parameter. */
	path: string;
	/** Form fields that the route reads besides the CSRF value and the owner revision. */
	fields: readonly string[];
	/** Build the action without its revision. {@link MemoryOwnerActionSchema} validates it. */
	action(fields: FormFields, projectId: string | undefined): object;
}

/** Form routes of the page, one per owner action. */
const MEMORY_FORMS: readonly MemoryForm[] = [
	{
		path: "/owner/memory/aliases/withdraw",
		fields: ["remote_key"],
		action: (fields) => ({
			action: "withdraw_alias",
			remote_key: fields.remote_key,
		}),
	},
	{
		path: "/owner/memory/projects/:projectId/state",
		fields: ["project_state"],
		action: (fields, projectId) => ({
			action: "set_project_state",
			project_id: projectId,
			state: fields.project_state,
		}),
	},
	{
		path: "/owner/memory/projects/:projectId/delete",
		fields: [],
		action: (_fields, projectId) => ({
			action: "delete_project",
			project_id: projectId,
		}),
	},
	{
		path: "/owner/memory/grants/controls",
		fields: ["grant_id", "capture_enabled", "recall_enabled"],
		action: (fields) => ({
			action: "set_grant_controls",
			grant_id: fields.grant_id,
			capture_enabled: booleanField(fields.capture_enabled),
			recall_enabled: booleanField(fields.recall_enabled),
		}),
	},
	{
		path: "/owner/memory/grants/revoke",
		fields: ["grant_id"],
		action: (fields) => ({
			action: "revoke_client",
			grant_id: fields.grant_id,
		}),
	},
	{
		path: "/owner/memory/budget",
		fields: ["daily_recalls", "monthly_recalls", "confirm_zero"],
		action: (fields) => ({
			action: "set_semantic_budget",
			budget: {
				// `null` fails the schema. `undefined` would take the schema default of zero.
				daily_recalls: countField(fields.daily_recalls) ?? null,
				monthly_recalls: countField(fields.monthly_recalls) ?? null,
			},
		}),
	},
	{
		path: "/owner/memory/conflicts/resolve",
		fields: ["conflict_id"],
		action: (fields) => ({
			action: "resolve_conflict",
			conflict_id: fields.conflict_id,
		}),
	},
];

/** Parse `true` or `false`. Every other text is `undefined`, which the action schema refuses. */
function booleanField(text: string | undefined): boolean | undefined {
	if (text === "true") return true;
	return text === "false" ? false : undefined;
}

/** Parse a plain decimal count. Every other text is `undefined`. */
function countField(text: string | undefined): number | undefined {
	return text !== undefined && /^\d{1,16}$/.test(text)
		? Number(text)
		: undefined;
}

/** Whether `next` stops semantic work that `current` allows. */
function stopsSemanticWork(
	current: MemorySemanticBudget,
	next: MemorySemanticBudget,
): boolean {
	const runs = current.daily_recalls > 0 && current.monthly_recalls > 0;
	return runs && (next.daily_recalls === 0 || next.monthly_recalls === 0);
}

/**
 * Register the owner memory page, its forms and the record pages on the owner application.
 *
 * - `GET /owner/memory`: the page with a new CSRF value.
 * - `POST` form routes: `303` to the page after an applied action. A refused action renders the
 *   page again with a message, the current state and a new CSRF value: `400` for an invalid form,
 *   `404` for an absent target, `409` for a busy project and `412` for another owner revision.
 * - A failed origin, Access or CSRF check gives plain text and changes nothing.
 * - Every route answers `404` when memory is off, and `503` when the Vault fails.
 */
export function registerOwnerMemoryRoutes(
	app: Hono<{ Bindings: Env }>,
	resolveRegistry: (env: Env, request: Request) => ClientRegistryGateway,
	resolveMemoryOwner: OwnerMemoryResolver,
): void {
	registerOwnerMemoryRecordRoutes(app, resolveRegistry, resolveMemoryOwner);
	registerOwnerImportRoutes(app, resolveRegistry, resolveMemoryOwner);

	/** Render the current page with a new CSRF value for `browserId`, and an optional refusal. */
	const renderCurrent = async (
		request: Request,
		env: Env,
		memory: OwnerMemoryPageGateway,
		ownerSubject: string,
		browserId: string,
		refusal?: { status: number; message: string },
	): Promise<Response> => {
		const view = await memory.readMemoryAdminView(ownerSubject);
		if (!view) return noStoreText("Unauthorized", 401);
		const csrf = crypto.randomUUID();
		await storeOwnerCsrf(resolveRegistry(env, request), {
			owner_subject: ownerSubject,
			browser_id: browserId,
			state: csrf,
			expires_at: Date.now() + OWNER_STATE_TTL_MS,
		});
		return new Response(
			renderMemoryPage({
				service: ownerServiceMetadata(env),
				csrf,
				message: refusal?.message,
				view,
			}),
			{
				status: refusal?.status ?? 200,
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
					"set-cookie": `${OWNER_BROWSER_COOKIE}=${browserId}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600`,
				},
			},
		);
	};

	app.get("/owner/memory", async (context) => {
		const { req, env } = context;
		const owner = await verifyOwnerAccess(req.raw, env);
		if (!owner) return noStoreText("Unauthorized", 401);
		const memory = resolveMemoryOwner(env, req.raw);
		if (!memory || !isCanonicalOwnerOrigin(req.raw, env))
			return noStoreText("Not found", 404);
		const browserId =
			readCookie(req.raw, OWNER_BROWSER_COOKIE) ?? crypto.randomUUID();
		if (!isUuid(browserId)) return noStoreText("Unauthorized", 401);
		try {
			return await renderCurrent(
				req.raw,
				env,
				memory,
				owner.subject,
				browserId,
			);
		} catch {
			return noStoreText("Unavailable", 503);
		}
	});

	for (const form of MEMORY_FORMS)
		app.post(form.path, async (context) => {
			const { env } = context;
			const request = context.req.raw;
			if (!isSameOrigin(request, env)) return noStoreText("Forbidden", 403);
			const owner = await verifyOwnerAccess(request, env);
			if (!owner) return noStoreText("Unauthorized", 401);
			const memory = resolveMemoryOwner(env, request);
			if (!memory) return noStoreText("Not found", 404);
			const submitted = await readForm(request, [
				...form.fields,
				"expected_owner_revision",
			]);
			const browserId = readCookie(request, OWNER_BROWSER_COOKIE);
			if (
				!submitted ||
				!browserId ||
				!isUuid(browserId) ||
				!isUuid(submitted.state)
			)
				return noStoreText("Invalid owner form", 400);
			/** Render the page again with the reason of one refusal. */
			const refuse = (status: number, message: string) =>
				renderCurrent(request, env, memory, owner.subject, browserId, {
					status,
					message,
				});
			try {
				const accepted = await consumeOwnerCsrf(resolveRegistry(env, request), {
					owner_subject: owner.subject,
					browser_id: browserId,
					state: submitted.state,
					now: Date.now(),
				});
				if (!accepted) return noStoreText("Invalid owner form", 403);
				const { fields } = submitted;
				const revision = countField(fields.expected_owner_revision);
				if (revision === undefined) return await refuse(400, INVALID_MESSAGE);
				const parsed = MemoryOwnerActionSchema.safeParse({
					...form.action(fields, context.req.param("projectId")),
					expected_owner_revision: revision,
				});
				if (!parsed.success)
					return await refuse(
						400,
						form.path === "/owner/memory/budget"
							? BUDGET_VALUES_MESSAGE
							: INVALID_MESSAGE,
					);
				const action = parsed.data;
				if (
					action.action === "set_semantic_budget" &&
					fields.confirm_zero !== "on"
				) {
					const state = await memory.readMemoryOwnerState(owner.subject);
					if (state && stopsSemanticWork(state.budget, action.budget))
						return await refuse(400, CONFIRM_ZERO_MESSAGE);
				}
				const outcome = await applyMemoryOwnerAction(
					memory,
					(revocation) => memory.cleanupRevokedGrants(revocation),
					owner.subject,
					action,
				);
				if (outcome.ok)
					return new Response(null, {
						status: 303,
						headers: {
							location: `${env.SERVICE_ORIGIN}/owner/memory`,
							"cache-control": "no-store",
						},
					});
				switch (outcome.code) {
					case "stale_revision":
						return await refuse(412, STALE_MESSAGE);
					case "in_use":
						return await refuse(409, IN_USE_MESSAGE);
					case "not_found":
						return await refuse(404, GONE_MESSAGES[action.action]);
				}
			} catch {
				return noStoreText("Unavailable", 503);
			}
		});
}
