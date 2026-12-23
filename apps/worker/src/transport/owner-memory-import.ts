import {
	MEMORY_IMPORT_SELECTION_MAX,
	type MemoryImportSelection,
	MemoryImportSelectionSchema,
} from "@vaultwire/protocol";
import {
	type ClientRegistryGateway,
	consumeOwnerCsrf,
	storeOwnerCsrf,
} from "@worker/application/clients";
import type {
	ImportCounts,
	ImportOutcome,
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
	RECORD_PAGE_HEADERS,
	REPEATED_CONFIRM_WAIT_MS,
} from "@worker/transport/owner-memory-records";
import { renderImportPage } from "@worker/transport/owner-pages/memory-import";
import type { Context, Hono } from "hono";

/** Web-only Vault operation. A project ID requests a list and a selection requests a preview or confirmation. */
export interface OwnerImportGateway {
	/** Only a verified owner with a fresh confirmation can request publication. */
	ownerMemoryImport(
		owner: string,
		input: string | MemoryImportSelection,
		publish: boolean,
	): Promise<ImportOutcome>;
}
/** A browser submits all selects but only checked items. Pair only checked IDs and only on preview. */
function pairDestination(value: string, form: URLSearchParams): string | null {
	const [id] = value.split(".");
	const choices = form.getAll(`destination.${id}`);
	if (!choices.length) return value;
	return choices.length === 1 && /^[^.]+\.(general|project)$/.test(value)
		? `${id}.${choices[0]}`
		: null;
}
/** Only a complete set of bounded counts can produce a success message. */
function report(query: Record<string, string>): string | undefined {
	const keys: (keyof ImportCounts)[] = [
		"published_project",
		"published_general",
		"duplicate",
		"retired",
		"discarded",
	];
	if (!keys.every((key) => /^\d{1,2}$/.test(query[key] ?? ""))) return;
	const total = keys.reduce((n, key) => n + Number(query[key]), 0);
	if (total < 1 || total > MEMORY_IMPORT_SELECTION_MAX) return;
	return `Published ${query.published_project} to the project and ${query.published_general} to general memory, with ${query.duplicate} duplicate, ${query.retired} retired and ${query.discarded} discarded.`;
}
/** Refusals never echo staged text or form values. */
function refusal(result: Extract<ImportOutcome, { code: string }>): Response {
	switch (result.code) {
		case "unavailable":
			return noStoreText("Unavailable", 503);
		case "capacity":
			return noStoreText(
				`Import stopped at the ${result.limit} limit. Nothing changed.`,
				507,
			);
		case "not_found":
			return noStoreText("Not found", 404);
		case "suspended":
			return noStoreText("The project is suspended. Nothing changed.", 409);
		case "changed":
			return noStoreText(
				"The selection changed, expired or was already processed. Review the current list.",
				412,
			);
		case "invalid":
			return noStoreText(
				"Select 1 to 25 items and confirm general memory separately.",
				400,
			);
	}
}
/** Register only Access routes. Never publish on a read, a preview or a repeated confirmation. */
export function registerOwnerImportRoutes(
	app: Hono<{ Bindings: Env }>,
	registry: (env: Env, request: Request) => ClientRegistryGateway,
	resolve: (env: Env, request: Request) => OwnerImportGateway | null,
): void {
	/** Check the browser before sending any staged text. The Vault rechecks every approval in its write transaction. */
	async function handle(
		{ env, req }: Context<{ Bindings: Env }>,
		step: "list" | "preview" | "publish",
	): Promise<Response> {
		const request = req.raw;
		if (step !== "list" && !isSameOrigin(request, env))
			return noStoreText("Forbidden", 403);
		const identity = await verifyOwnerAccess(request, env);
		if (!identity) return noStoreText("Unauthorized", 401);
		const memory = resolve(env, request);
		if (!memory || !isCanonicalOwnerOrigin(request, env))
			return noStoreText("Not found", 404);
		const owner = identity.subject;
		const cookie = readCookie(request, OWNER_BROWSER_COOKIE);
		const browser = cookie && isUuid(cookie) ? cookie : crypto.randomUUID();
		try {
			let input: string | MemoryImportSelection = req.query("project") ?? "";
			if (step !== "list") {
				const submitted = await readForm(
					request,
					["epoch", "project", "binding", "confirm_general"],
					{
						name: "item",
						limit: 8192,
						pair: step === "preview" ? pairDestination : undefined,
					},
				);
				if (!submitted || !isUuid(submitted.state) || cookie !== browser)
					return noStoreText("Invalid owner form", 400);
				const fresh = await consumeOwnerCsrf(registry(env, request), {
					owner_subject: owner,
					browser_id: browser,
					state: submitted.state,
					now: Date.now(),
				});
				const parsed = MemoryImportSelectionSchema.safeParse({
					...submitted.fields,
					confirm_general: submitted.fields.confirm_general === "on",
					items: submitted.repeated.map((value) => {
						const [, id, destination] = value.match(/^([^.]+)\.([^.]+)$/) ?? [];
						return { id, destination };
					}),
				});
				if (
					!parsed.success ||
					Boolean(parsed.data.binding) !== (step === "publish")
				)
					return refusal({ code: "invalid" });
				input = parsed.data;
				if (!fresh) {
					if (step === "publish") {
						await new Promise((resolve) =>
							setTimeout(resolve, REPEATED_CONFIRM_WAIT_MS),
						);
						const current = await memory.ownerMemoryImport(owner, input, false);
						if ("code" in current) return refusal(current);
						if ("view" in current && current.view.binding !== input.binding)
							return refusal({ code: "changed" });
					}
					return noStoreText("This form expired or was already used.", 403);
				}
			}
			const result = await memory.ownerMemoryImport(
				owner,
				input,
				step === "publish",
			);
			if ("code" in result) return refusal(result);
			if ("counts" in result) {
				if (typeof input === "string") throw new Error("Invalid import result");
				const query = new URLSearchParams({ project: input.project });
				for (const [key, n] of Object.entries(result.counts))
					query.set(key, String(n));
				return new Response(null, {
					status: 303,
					headers: {
						location: `${env.SERVICE_ORIGIN}/owner/memory/import?${query}`,
						"cache-control": "no-store",
					},
				});
			}
			const csrf = crypto.randomUUID();
			await storeOwnerCsrf(registry(env, request), {
				owner_subject: owner,
				browser_id: browser,
				state: csrf,
				expires_at: Date.now() + OWNER_STATE_TTL_MS,
			});
			return new Response(
				renderImportPage(
					result.view,
					csrf,
					ownerServiceMetadata(env),
					step === "list" ? report(req.query()) : undefined,
				),
				{
					headers: {
						...RECORD_PAGE_HEADERS,
						"set-cookie": `${OWNER_BROWSER_COOKIE}=${browser}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600`,
					},
				},
			);
		} catch {
			return noStoreText("Unavailable", 503);
		}
	}
	app.get("/owner/memory/import", (c) => handle(c, "list"));
	app.post("/owner/memory/import/preview", (c) => handle(c, "preview"));
	app.post("/owner/memory/import/publish", (c) => handle(c, "publish"));
}
