/**
 * Preference routes of the owner console API: the theme, the language and the time zone that the
 * service stores for each device of the owner. The guards and the headers are those of
 * `owner-api.ts`.
 * @packageDocumentation
 */
import {
	OWNER_API_PREFIX,
	OwnerApiErrorSchema,
	type OwnerPreferences,
	type OwnerPreferencesChangeRequest,
	OwnerPreferencesChangeRequestSchema,
	OwnerPreferencesSchema,
	OwnerPreferencesWriteResultSchema,
} from "@vaultwire/protocol";
import { LOCALE_COOKIE, THEME_COOKIE } from "@vaultwire/ui";
import { isSupportedTimeZone } from "@worker/application/owner-preferences";
import type { Env } from "@worker/env";
import {
	apiJson,
	apiRefusal,
	authorizeRead,
	beginChange,
	guarded,
	type OwnerApiRegistryResolver,
	queryMembers,
} from "@worker/transport/owner-api";
import type { Hono } from "hono";

/** Lifetime of a preference cookie in seconds: one year, as the console sets it. */
const COOKIE_SECONDS = 31_536_000;

/** Resolve the preference operations of the configured Vault. */
export type OwnerPreferencesResolver = (
	env: Env,
	request: Request,
) => {
	/** Read the preferences after the Vault checks the subject. `null` for another subject. */
	read(ownerSubject: string): Promise<unknown | null>;
	/**
	 * Apply one change at its observed revision after the Vault checks the subject. `null` for
	 * another subject. The result is an `OwnerPreferencesWriteResultSchema` value.
	 */
	write(
		ownerSubject: string,
		change: OwnerPreferencesChangeRequest,
	): Promise<unknown | null>;
};

/**
 * Body check of a change: the contract, and a time zone that the runtime knows. The route gives
 * it to `beginChange`, so a refused body does not consume the CSRF state.
 */
const ChangeBodySchema = OwnerPreferencesChangeRequestSchema.refine(
	(change) =>
		change.time_zone === null || isSupportedTimeZone(change.time_zone),
);

/**
 * Build the `Set-Cookie` value of one preference cookie of the Worker pages. `value` is
 * a registered identifier, or `null` to remove the cookie. The attributes are those that the
 * console writes, and the cookie is not `HttpOnly`, so the console can still replace it.
 */
function preferenceCookie(name: string, value: string | null): string {
	const life =
		value === null
			? "Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
			: `Max-Age=${COOKIE_SECONDS}`;
	return `${name}=${value ?? ""}; Path=/; ${life}; SameSite=Lax; Secure`;
}

/**
 * Build the answer of a saved change. It sets the `vw-theme` and the `vw-locale` cookie in the
 * browser that saved, so the pages that read them follow the stored theme and language: the
 * console document, the consent and device authorization pages, the message pages and `/open`.
 * The home page `/` reads no cookie. The system theme and the `auto` language remove their
 * cookie, and those pages then use the request.
 */
function savedResponse(preferences: OwnerPreferences): Response {
	const response = apiJson(OwnerPreferencesSchema, preferences);
	response.headers.append(
		"set-cookie",
		preferenceCookie(THEME_COOKIE, preferences.theme),
	);
	response.headers.append(
		"set-cookie",
		preferenceCookie(
			LOCALE_COOKIE,
			preferences.language === "auto" ? null : preferences.language,
		),
	);
	return response;
}

/**
 * Register `GET /preferences` and `POST /preferences`.
 *
 * `GET` gives `{ revision, theme, language, time_zone }`. Revision 0 with the defaults means
 * that the owner never saved a value. It refuses each query name with `400 invalid_form`, writes
 * nothing and sets no cookie.
 *
 * `POST` needs the body `{ revision, theme, language, time_zone }` with each member, where
 * `revision` is the revision that the owner read. `400 invalid_form` for a body outside the
 * contract or a time zone that the runtime does not know, before the CSRF state. `200` gives the
 * saved value with the new revision and sets the two page cookies. `412 stale_revision` gives
 * the current value in `preferences` and changes nothing.
 *
 * Both give `403 forbidden` only when the Vault gives `null` for the subject, and
 * `503 unavailable` for an absent or failed gateway, for each other result outside the contract
 * and for a change while the revision counter of the Vault is unreadable. The `503` of a change does not say if the change ran, and it is not
 * in `OWNER_API_REFUSALS_BEFORE_EFFECT_5XX`.
 */
export function registerOwnerPreferencesRoutes(
	app: Hono<{ Bindings: Env }>,
	registry: OwnerApiRegistryResolver,
	resolve?: OwnerPreferencesResolver,
): void {
	const route = `${OWNER_API_PREFIX}/preferences`;

	app.get(
		route,
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			if (!resolve) return apiRefusal.unavailable();
			const members = queryMembers(call.request);
			if (!members || Object.keys(members).length > 0)
				return apiRefusal.invalidForm();
			const preferences = await resolve(call.env, call.request).read(
				call.owner,
			);
			// Only `null` is the refusal of the Vault. The schema refuses each other bad result.
			if (preferences === null) return apiRefusal.forbidden();
			return apiJson(OwnerPreferencesSchema, preferences as OwnerPreferences);
		}),
	);

	app.post(
		route,
		guarded(async (context) => {
			const begun = await beginChange(
				context,
				registry,
				resolve !== undefined,
				undefined,
				ChangeBodySchema,
			);
			if (begun instanceof Response) return begun;
			const { call, body } = begun;
			if (!resolve) return apiRefusal.unavailable();
			const observed = await resolve(call.env, call.request).write(
				call.owner,
				OwnerPreferencesChangeRequestSchema.parse(body),
			);
			// Only `null` proves that the Vault refused the subject before the change. Each other
			// result that is not of the contract can come after a commit, so the schema makes it
			// a `503`, which does not say that nothing changed.
			if (observed === null) return apiRefusal.forbidden();
			const result = OwnerPreferencesWriteResultSchema.parse(observed);
			switch (result.status) {
				case "saved":
					return savedResponse(result.preferences);
				case "stale":
					return apiJson(
						OwnerApiErrorSchema,
						{
							code: "stale_revision",
							message: "The preferences changed. Review them and try again.",
							preferences: result.preferences,
						},
						412,
					);
				case "invalid_time_zone":
					return apiRefusal.invalidForm();
			}
		}),
	);
}
