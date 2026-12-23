/**
 * Routes of the owner record pages under `/owner/memory/records`, behind Cloudflare Access: the
 * list, the preview of a deletion and the deletion. These are the only owner pages that show
 * stored note text.
 * @packageDocumentation
 */
import { MEMORY_RECORD_SELECTION_MAX } from "@vaultwire/protocol";
import {
	type ClientRegistryGateway,
	consumeOwnerCsrf,
	storeOwnerCsrf,
} from "@worker/application/clients";
import {
	type MemoryDeletion,
	type MemoryDeletionOutcome,
	type MemoryRecordEntry,
	type MemoryRecordsView,
	parseMemoryDeletion,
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
	memoryCount,
	memoryRecordsUrl,
	renderMemoryDeletionPreview,
	renderMemoryRecordsPage,
} from "@worker/transport/owner-pages/memory-records";
import type { Context, Hono } from "hono";

/** Record operations of the pages on the configured Vault. */
export interface OwnerMemoryRecordsGateway {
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
}

/**
 * Headers of every page with record text. The policy stops each script and each load, also when an
 * escape is missing. `no-transform` stops the edge feature that rewrites e-mail addresses in HTML
 * with a script.
 */
export const RECORD_PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store, no-transform",
	"content-security-policy":
		"default-src 'none'; script-src 'none'; object-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
	"x-content-type-options": "nosniff",
} as const;

/**
 * Largest record form in bytes. A full scope of 256 records needs about 13 KB, so a too large
 * selection gets its own message and not a plain refusal.
 */
const RECORD_FORM_LIMIT = 16_384;

/**
 * Wait in milliseconds before a used confirm form reads the records again. The second request of a
 * double click can read them before the first request deletes them.
 */
export const REPEATED_CONFIRM_WAIT_MS = 300;

/** Message for an empty, too large or malformed selection. */
const SELECTION_MESSAGE = `Select from 1 through ${MEMORY_RECORD_SELECTION_MAX} memories.`;
/** Message when a selected memory is not as the owner saw it. It is normal after a double click. */
const CHANGED_MESSAGE =
	"Some of these memories changed or are already deleted. This form deleted nothing. The list shows the current memories.";
/** Message for a form whose CSRF value is used or expired, while its memories are still current. */
const USED_FORM_MESSAGE =
	"This form was already used or is too old, so it deleted nothing. Select the memories again.";
/** Message for a selection of a suspended project. */
const SUSPENDED_MESSAGE =
	"The project is suspended, so nothing was deleted. Resume the project to delete memories.";

/** One verified request of the record pages. */
interface RecordsRequest {
	/** Worker environment. */
	env: Env;
	/** Original request. */
	request: Request;
	/** Verified owner subject. */
	owner: string;
	/** Record operations of the configured Vault. */
	memory: OwnerMemoryRecordsGateway;
}

/** Parse `<memory_id>.<ledger_rev>`. The protocol schema checks both parts later. */
function recordRef(value: string): unknown {
	const [, id, revision] = value.match(/^([^.]+)\.(\d{1,16})$/) ?? [];
	return { memory_id: id, ledger_rev: Number(revision) };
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

/** Count of the success message, from 1 through 64, or `undefined` for every other text. */
function deletedCount(text: string | undefined): number | undefined {
	if (text === undefined || !/^\d{1,2}$/.test(text)) return undefined;
	const count = Number(text);
	return count >= 1 && count <= MEMORY_RECORD_SELECTION_MAX ? count : undefined;
}

/**
 * Register the record pages on the owner application.
 *
 * - `GET /owner/memory/records?scope=<project_id|general>`: the current records of one scope.
 * - `POST /owner/memory/records/preview`: the selected records again, with the effects and one
 *   confirm button. It changes no record.
 * - `POST /owner/memory/records/delete`: `303` to the list with the number of deleted records.
 *
 * A refused form shows the current list with a message: `400` for an invalid selection, `403` for
 * a used or expired form, `409` for a suspended project, and `412` when a record changed or is
 * already deleted. `401` without an owner assertion, `403` in plain text for another origin, `404`
 * for an unknown scope, another host or memory off, and `503` when the Vault fails.
 */
export function registerOwnerMemoryRecordRoutes(
	app: Hono<{ Bindings: Env }>,
	resolveRegistry: (env: Env, request: Request) => ClientRegistryGateway,
	resolveRecords: (
		env: Env,
		request: Request,
	) => OwnerMemoryRecordsGateway | null,
): void {
	/** Send one page whose form carries a new CSRF value, bound to the browser of the request. */
	const sendPage = async (
		{ env, request, owner }: RecordsRequest,
		status: number,
		render: (csrf: string) => string,
	): Promise<Response> => {
		const cookie = readCookie(request, OWNER_BROWSER_COOKIE);
		const browserId = cookie && isUuid(cookie) ? cookie : crypto.randomUUID();
		const csrf = crypto.randomUUID();
		await storeOwnerCsrf(resolveRegistry(env, request), {
			owner_subject: owner,
			browser_id: browserId,
			state: csrf,
			expires_at: Date.now() + OWNER_STATE_TTL_MS,
		});
		return new Response(render(csrf), {
			status,
			headers: {
				...RECORD_PAGE_HEADERS,
				"set-cookie": `${OWNER_BROWSER_COOKIE}=${browserId}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600`,
			},
		});
	};

	/** Send the current list of `view` with an optional message. */
	const sendList = (
		call: RecordsRequest,
		view: MemoryRecordsView,
		status = 200,
		message?: string,
	): Promise<Response> =>
		sendPage(call, status, (csrf) =>
			renderMemoryRecordsPage({
				service: ownerServiceMetadata(call.env),
				csrf,
				view,
				message,
			}),
		);

	/**
	 * Register one form route. `accept` runs with a valid selection and a fresh CSRF value. With
	 * `repeatable`, a used form first gives an open deletion of the same form time to end.
	 */
	const form = (
		path: string,
		repeatable: boolean,
		accept: (
			call: RecordsRequest,
			selection: MemoryDeletion,
			view: MemoryRecordsView,
		) => Promise<Response>,
	): void => {
		app.post(path, async (context: Context<{ Bindings: Env }>) => {
			const { env } = context;
			const request = context.req.raw;
			if (!isSameOrigin(request, env)) return noStoreText("Forbidden", 403);
			const identity = await verifyOwnerAccess(request, env);
			if (!identity) return noStoreText("Unauthorized", 401);
			const memory = resolveRecords(env, request);
			if (!memory) return noStoreText("Not found", 404);
			const submitted = await readForm(request, ["scope", "epoch"], {
				name: "record",
				limit: RECORD_FORM_LIMIT,
			});
			if (!submitted) return noStoreText("Invalid owner form", 400);
			const owner = identity.subject;
			const call = { env, request, owner, memory };
			const browserId = readCookie(request, OWNER_BROWSER_COOKIE);
			try {
				const fresh =
					browserId !== null &&
					isUuid(browserId) &&
					isUuid(submitted.state) &&
					(await consumeOwnerCsrf(resolveRegistry(env, request), {
						owner_subject: owner,
						browser_id: browserId,
						state: submitted.state,
						now: Date.now(),
					}));
				const scope = submitted.fields.scope ?? "";
				let view = await memory.readMemoryRecords(owner, scope);
				if (!view) return noStoreText("Not found", 404);
				const selection = parseMemoryDeletion({
					scope: submitted.fields.scope,
					epoch: submitted.fields.epoch,
					items: submitted.repeated.map(recordRef),
				});
				if (!selection)
					return await sendList(call, view, 400, SELECTION_MESSAGE);
				if (!fresh && repeatable && selectedRecords(view, selection)) {
					await new Promise((resolve) =>
						setTimeout(resolve, REPEATED_CONFIRM_WAIT_MS),
					);
					view = (await memory.readMemoryRecords(owner, scope)) ?? view;
				}
				// This comes before the CSRF answer, so a repeated confirm says what is true now.
				if (!selectedRecords(view, selection))
					return await sendList(call, view, 412, CHANGED_MESSAGE);
				if (!fresh) return await sendList(call, view, 403, USED_FORM_MESSAGE);
				if (view.suspended)
					return await sendList(call, view, 409, SUSPENDED_MESSAGE);
				return await accept(call, selection, view);
			} catch {
				return noStoreText("Unavailable", 503);
			}
		});
	};

	app.get("/owner/memory/records", async (context) => {
		const { req, env } = context;
		const identity = await verifyOwnerAccess(req.raw, env);
		if (!identity) return noStoreText("Unauthorized", 401);
		const memory = resolveRecords(env, req.raw);
		if (!memory || !isCanonicalOwnerOrigin(req.raw, env))
			return noStoreText("Not found", 404);
		const owner = identity.subject;
		try {
			const view = await memory.readMemoryRecords(
				owner,
				req.query("scope") ?? "",
			);
			if (!view) return noStoreText("Not found", 404);
			const deleted = deletedCount(req.query("deleted"));
			return await sendList(
				{ env, request: req.raw, owner, memory },
				view,
				200,
				deleted === undefined ? undefined : `Deleted ${memoryCount(deleted)}.`,
			);
		} catch {
			return noStoreText("Unavailable", 503);
		}
	});

	form("/owner/memory/records/preview", false, (call, selection, view) =>
		sendPage(call, 200, (csrf) =>
			renderMemoryDeletionPreview({
				service: ownerServiceMetadata(call.env),
				csrf,
				view: { ...view, records: selectedRecords(view, selection) ?? [] },
			}),
		),
	);

	form("/owner/memory/records/delete", true, async (call, selection) => {
		const { env, memory, owner } = call;
		const outcome = await memory.deleteMemoryRecords(owner, selection);
		if (outcome.ok)
			return new Response(null, {
				status: 303,
				headers: {
					location: `${env.SERVICE_ORIGIN}${memoryRecordsUrl(selection.scope)}&deleted=${outcome.deleted}`,
					"cache-control": "no-store",
				},
			});
		// Another write came between the read and the deletion.
		const view = await memory.readMemoryRecords(owner, selection.scope);
		if (!view || outcome.code === "not_found")
			return noStoreText("Not found", 404);
		return outcome.code === "suspended"
			? sendList(call, view, 409, SUSPENDED_MESSAGE)
			: sendList(call, view, 412, CHANGED_MESSAGE);
	});
}
