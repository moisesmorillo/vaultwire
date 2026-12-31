import {
	OAuthAuthorizationServer,
	type OAuthAuthorizationServerOptions,
	OAuthError,
	type OAuthResourceHandler,
	OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";
import {
	type AuthorizationContext,
	AuthorizationContextSchema,
	DEVICE_CALLBACK_URI,
	LocalAuthConfigurationSchema,
	MEMORY_OWNER_TOKEN_TTL_SECONDS,
	type MemoryAuthorizationContext,
	MemoryAuthorizationContextSchema,
	MemoryEnrollmentRequestSchema,
	type MemoryOwnerAuthorizationContext,
	MemoryOwnerAuthorizationContextSchema,
	MemoryScopeSchema,
	memoryRoleForScopes,
	normalizeGitRemote,
	OwnerScopeSchema,
	VaultScopeSchema,
} from "@vaultwire/protocol";
import { deriveClientIdentity } from "@worker/application/client-names";
import type {
	OwnerCleanupExternalCallBudget,
	ProviderGrantCleanup,
} from "@worker/application/clients";
import type { Env } from "@worker/env";
import { verifyOwnerAccess } from "@worker/infrastructure/auth/access";
import { deriveProviderUserId } from "@worker/infrastructure/auth/provider-identity";
import {
	renderConsentPage,
	renderMemoryConsentPage,
	renderOwnerConsentPage,
} from "@worker/transport/pages/consent";
import { pageHeaders } from "@worker/transport/pages/headers";
import { withMessagePage } from "@worker/transport/pages/message";
import {
	PREFERENCE_VARY,
	readPagePreferences,
} from "@worker/transport/pages/preferences";
import { Hono } from "hono";

/** Vault OAuth scope vocabulary of the origin and `/mcp` resources. */
const SCOPES = VaultScopeSchema.options;

/** Memory OAuth scope vocabulary of the `/memory` resource only. */
const MEMORY_SCOPES = MemoryScopeSchema.options;

/** Internal request field added only after provider token validation. */
const CONTEXT_HEADER = "X-OAB-Verified-Authorization";

/** Internal request field added only after memory-resource token validation. */
const MEMORY_CONTEXT_HEADER = "X-OAB-Verified-Memory-Authorization";

/**
 * Path of the memory protected resource below the service origin. Its routes are
 * `/memory/mcp` and `/memory/v1/`. A memory token is valid only below this path.
 */
const MEMORY_RESOURCE_PATH = "/memory";

/** Authorization query parameter that carries the repository remote of a memory enrollment. */
const MEMORY_REMOTE_PARAMETER = "vaultwire_remote";

/** Owner console OAuth scope vocabulary of the `/console` resource only. */
const OWNER_SCOPES = OwnerScopeSchema.options;

/** Internal request field added only after owner-console token validation. */
const OWNER_CONTEXT_HEADER = "X-OAB-Verified-Owner-Authorization";

/**
 * Path of the owner console protected resource below the service origin. Its bearer routes are
 * below `/console/`. Cloudflare Access protects `/owner/*`, so a bearer request there would
 * meet an Access login, not this resource.
 */
const CONSOLE_RESOURCE_PATH = "/console";

/** Whether this deployment enables the memory resource: only the exact value `"true"`. */
export function isMemoryEnabled(env: Pick<Env, "MEMORY_ENABLED">): boolean {
	return env.MEMORY_ENABLED === "true";
}

/**
 * Every scope this deployment can issue: vault scopes, plus memory scopes and the owner console
 * scope when memory is enabled.
 */
function issuableScopes(env: Pick<Env, "MEMORY_ENABLED">): readonly string[] {
	return isMemoryEnabled(env)
		? [...SCOPES, ...MEMORY_SCOPES, ...OWNER_SCOPES]
		: SCOPES;
}

/** Whether `scope` is the owner console scope. */
function isOwnerScope(scope: string): boolean {
	return (OWNER_SCOPES as readonly string[]).includes(scope);
}

/**
 * The requested scopes without the owner console scope. A vault or memory resource request can
 * carry `owner:memory`, for example from a client that asks for every advertised scope. The
 * consent shows and grants the other scopes only.
 */
function withoutOwnerScope(scope: readonly string[]): string[] {
	return scope.filter((item) => !isOwnerScope(item));
}

/** Whether `scope` is exactly the one owner console scope, alone. */
function isOwnerScopeSet(scope: readonly string[]): boolean {
	return scope.length === 1 && scope[0] === "owner:memory";
}

/** Whether `scope` belongs to the memory vocabulary. */
function isMemoryScope(scope: string): boolean {
	return (MEMORY_SCOPES as readonly string[]).includes(scope);
}

/**
 * Path of the MCP protected resource below the service origin. A token for
 * `<origin>/mcp` is valid only on `/mcp`, and an origin token is valid only on `/v1`.
 * Keep it equal to the challenge path in `transport/mcp-http.ts`.
 */
const MCP_RESOURCE_PATH = "/mcp";

/** Path prefix of the plugin sync API, protected by the origin resource. */
const SYNC_API_PATH = "/v1";

/**
 * Path prefixes of the two capability routes below `/v1`. A request there carries a signed
 * one-use token in its path instead of a bearer token, so it skips the origin resource.
 */
const TRANSFER_PATH_PREFIXES = ["/v1/uploads/", "/v1/downloads/"] as const;

/** RFC 9728 well-known prefix. The origin resource serves it exactly; `/mcp` appends its path. */
const PROTECTED_RESOURCE_METADATA_PATH =
	"/.well-known/oauth-protected-resource";

/** RFC 8414 metadata path for an issuer without a path, served by the authorization server. */
const AUTHORIZATION_SERVER_METADATA_PATH =
	"/.well-known/oauth-authorization-server";

/**
 * Paths that `OAuthAuthorizationServer.fetch` serves: its metadata, and the token and
 * registration endpoints taken from the same options, so routing cannot drift from them.
 */
function authorizationServerPaths(
	options: OAuthAuthorizationServerOptions<Env>,
): string[] {
	return [
		AUTHORIZATION_SERVER_METADATA_PATH,
		options.tokenEndpoint,
		options.clientRegistrationEndpoint,
	].flatMap((endpoint) =>
		endpoint === undefined ? [] : [new URL(endpoint, options.issuer).pathname],
	);
}

/** Whether `pathname` is `base` or a descendant of it at a path-segment boundary. */
function isPathWithin(pathname: string, base: string): boolean {
	return pathname === base || pathname.startsWith(`${base}/`);
}

/** Reject private redirect schemes except the one callback routed by the Obsidian adapter. */
function hasUnapprovedPrivateRedirectUri(value: unknown): boolean {
	if (!Array.isArray(value)) return false;
	return value.some((uri) => {
		if (typeof uri !== "string") return false;
		try {
			const protocol = new URL(uri).protocol;
			return (
				protocol !== "https:" &&
				protocol !== "http:" &&
				uri !== DEVICE_CALLBACK_URI
			);
		} catch {
			return false;
		}
	});
}

/**
 * Build fixed-origin authorization-server options with strict grants and validated scopes.
 *
 * The server issues tokens for two protected resources. The origin resource covers the
 * plugin sync API at `/v1`, because the plugin sends `resource=<origin>`. The
 * `<origin>/mcp` resource covers the MCP transport, because MCP clients send the canonical
 * URI of the MCP server. A grant keeps its resource for its lifetime, so a grant bound to
 * one resource cannot refresh for the other (`invalid_target`).
 *
 * `legacyGrantResource` is the origin: a grant stored without a resource predates resource
 * binding and came from the origin-only configuration, so it stays valid where it was valid
 * for the plugin. `defaultResource` is `<origin>/mcp`: only an authorization request without
 * `resource` uses it. The plugin always sends the origin, so such a request comes from an
 * MCP client, and an origin token would be refused at `/mcp`.
 *
 * Returns `null` when the service origin, owner, KV, or object name is not configured, or
 * when the origin is not a bare HTTPS origin.
 */
export function createAuthorizationServerOptions(
	env: Env,
): OAuthAuthorizationServerOptions<Env> | null {
	const config = LocalAuthConfigurationSchema.safeParse({
		SERVICE_ORIGIN: env.SERVICE_ORIGIN,
		ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
		ACCESS_AUDIENCE: env.ACCESS_AUDIENCE,
		OWNER_SUBJECT: env.OWNER_SUBJECT,
	});
	if (!config.success) return null;
	const origin = config.data.SERVICE_ORIGIN;
	if (
		!origin ||
		!config.data.OWNER_SUBJECT ||
		!env.OAUTH_KV ||
		!env.VAULT_OBJECT_NAME
	)
		return null;
	let serviceOrigin: string;
	try {
		const parsed = new URL(origin);
		if (
			parsed.protocol !== "https:" ||
			parsed.origin !== origin ||
			parsed.pathname !== "/" ||
			parsed.search ||
			parsed.hash
		)
			return null;
		serviceOrigin = parsed.origin;
	} catch {
		return null;
	}
	const memoryEnabled = isMemoryEnabled(env);
	const memoryResource = `${serviceOrigin}${MEMORY_RESOURCE_PATH}`;
	const consoleResource = `${serviceOrigin}${CONSOLE_RESOURCE_PATH}`;
	return {
		issuer: serviceOrigin,
		resources: [
			serviceOrigin,
			`${serviceOrigin}${MCP_RESOURCE_PATH}`,
			...(memoryEnabled ? [memoryResource, consoleResource] : []),
		],
		defaultResource: `${serviceOrigin}${MCP_RESOURCE_PATH}`,
		legacyGrantResource: serviceOrigin,
		authorizeEndpoint: `${serviceOrigin}/authorize`,
		tokenEndpoint: `${serviceOrigin}/oauth/token`,
		clientRegistrationEndpoint: `${serviceOrigin}/oauth/register`,
		clientIdMetadataDocumentEnabled: false,
		allowTokenExchangeGrant: false,
		allowPrivateUseRedirectUris: true,
		disallowPublicClientRegistration: false,
		clientRegistrationCallback: ({ clientMetadata }) => {
			if (hasUnapprovedPrivateRedirectUri(clientMetadata.redirect_uris))
				return {
					code: "invalid_client_metadata",
					description: "Only the configured plugin callback is supported",
				};
			const grants = clientMetadata.grant_types;
			const responses = clientMetadata.response_types;
			if (
				!Array.isArray(grants) ||
				grants.some(
					(grant) =>
						grant !== "authorization_code" && grant !== "refresh_token",
				) ||
				!Array.isArray(responses) ||
				responses.some((response) => response !== "code")
			)
				return {
					code: "invalid_client_metadata",
					description: "Only code and refresh grants are supported",
				};
		},
		scopesSupported: [...issuableScopes(env)],
		accessTokenTTL: 3600,
		refreshTokenTTL: 2_592_000,
		cookiePrefix: "__Host-oab-",
		tokenExchangeCallback: async ({
			grantType,
			clientId,
			grantId,
			scope,
			requestedScope,
			userId,
			props,
			resource,
			env: callbackEnv,
		}) => {
			if (grantType !== "authorization_code" && grantType !== "refresh_token") {
				throw new Error("Unsupported grant type");
			}
			if (scope.some((item) => !issuableScopes(env).includes(item))) {
				throw new Error("Unknown scope");
			}
			// The owner console token is one exact scope on one resource, issued at code exchange
			// only. It never refreshes, because the grant issues no refresh token.
			const isConsoleResource = memoryEnabled && resource === consoleResource;
			if (
				isConsoleResource
					? grantType !== "authorization_code" ||
						!isOwnerScopeSet(scope) ||
						!isOwnerScopeSet(requestedScope)
					: scope.some(isOwnerScope)
			)
				throw new OAuthError("invalid_grant", {
					description: "Client consent is no longer current",
				});
			const isMemoryResource = memoryEnabled && resource === memoryResource;
			const memoryRole = isMemoryResource ? memoryRoleForScopes(scope) : null;
			if (isMemoryResource ? memoryRole === null : scope.some(isMemoryScope))
				throw new OAuthError("invalid_grant", {
					description: "Client consent is no longer current",
				});
			// A downscope outside the issuance matrix is a bad request, not a bad grant. The
			// provider revokes the whole grant on `invalid_grant`, so this uses `invalid_scope`.
			if (isMemoryResource && memoryRoleForScopes(requestedScope) === null)
				throw new OAuthError("invalid_scope", {
					description: "The requested scopes are not one memory role",
				});
			const callbackConfig = LocalAuthConfigurationSchema.safeParse({
				SERVICE_ORIGIN: callbackEnv.SERVICE_ORIGIN,
				ACCESS_TEAM_DOMAIN: callbackEnv.ACCESS_TEAM_DOMAIN,
				ACCESS_AUDIENCE: callbackEnv.ACCESS_AUDIENCE,
				OWNER_SUBJECT: callbackEnv.OWNER_SUBJECT,
			});
			if (!callbackConfig.success)
				throw new OAuthError("invalid_grant", {
					description: "Client consent is no longer current",
				});
			const ownerSubject = callbackConfig.data.OWNER_SUBJECT;
			const objectName = callbackEnv.VAULT_OBJECT_NAME;
			if (
				!ownerSubject ||
				!objectName ||
				objectName !== env.VAULT_OBJECT_NAME ||
				callbackConfig.data.SERVICE_ORIGIN !== serviceOrigin ||
				ownerSubject !== config.data.OWNER_SUBJECT
			)
				throw new OAuthError("invalid_grant", {
					description: "Client consent is no longer current",
				});
			const opaqueUserId = await deriveProviderUserId(
				ownerSubject,
				serviceOrigin,
			);
			if (userId !== opaqueUserId && userId !== ownerSubject)
				throw new OAuthError("invalid_grant", {
					description: "Client consent is no longer current",
				});
			const generation = props?.generation;
			const consentId = props?.consent_id;
			const registry = callbackEnv.VAULTS.get(
				callbackEnv.VAULTS.idFromName(objectName),
			);
			const clientGrant = {
				owner_subject: ownerSubject,
				client_id: clientId,
				grant_id: grantId,
				generation,
				consent_id: consentId,
			};
			const accepted = isConsoleResource
				? await registry.registerOwnerClientGrant(clientGrant)
				: memoryRole === null
					? await registry.registerClientGrant(clientGrant)
					: await registry.registerMemoryClientGrant(clientGrant, memoryRole);
			if (!accepted)
				throw new OAuthError("invalid_grant", {
					description: "Client consent is no longer current",
				});
			return {
				newProps: {
					...props,
					client_id: clientId,
					grant_id: grantId,
					generation,
					consent_id: consentId,
				},
				accessTokenScope: [...requestedScope],
				...(isConsoleResource
					? {
							accessTokenTTL: MEMORY_OWNER_TOKEN_TTL_SECONDS,
							refreshTokenTTL: 0,
						}
					: {}),
			};
		},
	};
}

/**
 * Render Access-protected consent and complete or decline the provider request.
 *
 * The page renderers escape each provider value, so this handler passes plain text. The theme
 * and the language of a page come from the request cookies and `Accept-Language`.
 *
 * The consent form has no name field, and the POST ignores any `client_name` form field.
 * On approval, the Worker derives the stored client name from the registered client
 * (redirect URIs and `client_name`) and the browser's platform headers.
 */
export function createAuthorizeHandler(): ExportedHandler<Env> {
	const app = new Hono<{ Bindings: Env }>();
	app.get("/authorize", async (context) => {
		const owner = await verifyOwnerAccess(context.req.raw, context.env);
		if (
			!owner ||
			!context.env.SERVICE_ORIGIN ||
			!context.env.OAUTH_KV ||
			!context.env.VAULT_OBJECT_NAME
		) {
			return context.text("Unauthorized", 401);
		}
		const options = createAuthorizationServerOptions(context.env);
		if (!options) return context.text("OAuth is not configured", 503);
		try {
			const api = new OAuthAuthorizationServer(options).getOAuthApi(
				context.env,
			);
			const authRequest = await api.parseAuthRequest(context.req.raw);
			if (
				hasUnapprovedPrivateRedirectUri([authRequest.redirectUri]) ||
				authRequest.codeChallengeMethod !== "S256" ||
				!authRequest.codeChallenge ||
				authRequest.scope.some(
					(scope) => !issuableScopes(context.env).includes(scope),
				)
			)
				return context.text("Invalid authorization request", 400);
			const description = await api.describeConsent(authRequest);
			// Only a request for the console resource reaches the owner page. Another resource
			// never shows or grants `owner:memory`: the vault page filters it out, as it does
			// the memory scopes, and its form accepts vault scopes only.
			if (
				isMemoryEnabled(context.env) &&
				authRequest.resource ===
					`${context.env.SERVICE_ORIGIN}${CONSOLE_RESOURCE_PATH}`
			)
				return await ownerConsentResponse(
					context.env.SERVICE_ORIGIN,
					authRequest,
					description,
					api,
					context.req.raw,
				);
			if (
				isMemoryEnabled(context.env) &&
				authRequest.resource ===
					`${context.env.SERVICE_ORIGIN}${MEMORY_RESOURCE_PATH}`
			)
				return await memoryConsentResponse(
					context.env,
					{
						origin: context.env.SERVICE_ORIGIN,
						objectName: context.env.VAULT_OBJECT_NAME,
					},
					owner.subject,
					context.req.raw,
					authRequest,
					description,
					api,
				);
			const consent = await api.beginConsent(authRequest);
			return consentHtml(
				renderConsentPage({
					...readPagePreferences(context.req.raw.headers),
					clientName: description.clientName,
					clientId: description.clientId,
					host: new URL(context.env.SERVICE_ORIGIN).host,
					redirectUri: description.redirectUri,
					requestedOn: null,
					scopes: description.scope.filter(
						(scope) => !isMemoryScope(scope) && !isOwnerScope(scope),
					),
					handle: consent.handle,
				}),
				200,
				consent.headers,
			);
		} catch {
			return context.text("Invalid authorization request", 400);
		}
	});
	app.post("/authorize/consent", async (context) => {
		const owner = await verifyOwnerAccess(context.req.raw, context.env);
		if (
			!owner ||
			!context.env.SERVICE_ORIGIN ||
			!context.env.OAUTH_KV ||
			!context.env.VAULT_OBJECT_NAME
		) {
			return context.text("Unauthorized", 401);
		}
		const options = createAuthorizationServerOptions(context.env);
		if (!options) return context.text("OAuth is not configured", 503);
		try {
			const browserRequest = new Request(context.req.raw.url, {
				method: "GET",
				headers: context.req.raw.headers,
			});
			const form = await context.req.formData();
			const decisions = form.getAll("decision");
			if (
				decisions.length !== 1 ||
				typeof decisions[0] !== "string" ||
				(decisions[0] !== "approve" && decisions[0] !== "deny")
			)
				return context.text("Invalid consent decision", 400);
			const decision = decisions[0];
			const handle = String(form.get("handle") ?? "");
			const api = new OAuthAuthorizationServer(options).getOAuthApi(
				context.env,
			);
			if (decision === "deny") {
				const denied = await api.denyConsent(browserRequest, handle);
				return new Response(null, {
					status: 302,
					headers: new Headers(denied.headers),
				});
			}
			const consent = await api.approveConsent(browserRequest, handle);
			if (
				isMemoryEnabled(context.env) &&
				consent.request.resource ===
					`${context.env.SERVICE_ORIGIN}${CONSOLE_RESOURCE_PATH}`
			)
				return await approveOwnerConsent(
					context.env,
					{
						origin: context.env.SERVICE_ORIGIN,
						objectName: context.env.VAULT_OBJECT_NAME,
					},
					owner.subject,
					context.req.raw,
					consent,
					api,
				);
			if (
				isMemoryEnabled(context.env) &&
				consent.request.resource ===
					`${context.env.SERVICE_ORIGIN}${MEMORY_RESOURCE_PATH}`
			)
				return await approveMemoryConsent(
					context.env,
					{
						origin: context.env.SERVICE_ORIGIN,
						objectName: context.env.VAULT_OBJECT_NAME,
					},
					owner.subject,
					context.req.raw,
					consent,
					form,
					api,
				);
			const selectedValues = form.getAll("scope");
			const selectedScopes: string[] = [];
			for (const scope of selectedValues) {
				if (
					typeof scope !== "string" ||
					!(SCOPES as readonly string[]).includes(scope) ||
					!consent.request.scope.includes(scope) ||
					selectedScopes.includes(scope)
				)
					return context.text("Invalid consent scopes", 400);
				selectedScopes.push(scope);
			}
			if (!selectedScopes.includes("vault:read"))
				return context.text("Invalid consent scopes", 400);
			const registered = await api.lookupClient(consent.request.clientId);
			const { name, kind } = deriveClientIdentity({
				redirectUris: registered?.redirectUris ?? [],
				clientName: registered?.clientName,
				platform: {
					secChUaPlatform: context.req.header("sec-ch-ua-platform") ?? null,
					userAgent: context.req.header("user-agent") ?? null,
				},
			});
			const registry = context.env.VAULTS.get(
				context.env.VAULTS.idFromName(context.env.VAULT_OBJECT_NAME),
			);
			const fence = await registry.beginClientConsent(
				owner.subject,
				consent.request.clientId,
				name,
				kind,
			);
			const ownerIdentity = await deriveProviderUserId(
				owner.subject,
				context.env.SERVICE_ORIGIN,
			);
			const result = await api.completeAuthorization({
				request: consent.request,
				userId: ownerIdentity,
				metadata: { client_name: name },
				revokeExistingGrants: false,
				scope: selectedScopes,
				props: {
					client_id: consent.request.clientId,
					generation: fence.generation,
					consent_id: fence.consent_id,
				},
			});
			return new Response(null, {
				status: 302,
				headers: new Headers([
					["location", result.redirectTo],
					["cache-control", "no-store"],
					...consent.headers,
				]),
			});
		} catch {
			return context.text("Invalid or expired consent", 400);
		}
	});
	return {
		/**
		 * Serve the consent routes. A browser navigation gets a styled page for a plain-text
		 * error. Each other client gets the plain response of the route without a change.
		 */
		async fetch(request, env, context) {
			return await withMessagePage(
				request,
				await app.fetch(request, env, context),
			);
		},
	};
}

/** Functional provider API used by the consent routes. */
type OAuthConsentApi = ReturnType<OAuthAuthorizationServer<Env>["getOAuthApi"]>;

/** One parsed provider authorization request. */
type ParsedAuthRequest = Awaited<
	ReturnType<OAuthConsentApi["parseAuthRequest"]>
>;

/** Provider description of one authorization request for the consent page. */
type ConsentDescription = Awaited<
	ReturnType<OAuthConsentApi["describeConsent"]>
>;

/** One approved provider consent, before authorization completes. */
type ApprovedConsent = Awaited<ReturnType<OAuthConsentApi["approveConsent"]>>;

/** Service origin and Vault object name, both checked present by the consent route. */
interface ConsentConfiguration {
	/** Canonical service origin, without a trailing slash. */
	origin: string;
	/** Configured name of the one Vault object, the only memory authority. */
	objectName: string;
}

/** Return the Vault stub of the configured object name. */
function configuredVault(env: Env, configuration: ConsentConfiguration) {
	return env.VAULTS.get(env.VAULTS.idFromName(configuration.objectName));
}

/**
 * Return an HTML consent page with the page security headers, `no-store`, and the provider
 * consent headers.
 *
 * With `providerHeaders` the page has a form. Its policy then sets no `form-action`: the
 * approval answers with a redirect to the client, and a browser applies `form-action` to that
 * redirect. The provider policy stays as a second `Content-Security-Policy` value, so a
 * browser applies both. Each other provider header replaces the page header of the same name,
 * and each provider cookie is added. Without `providerHeaders` the page is a refusal with no
 * form, and its policy allows no form target.
 */
function consentHtml(
	html: string,
	status: number,
	providerHeaders?: Iterable<[string, string]>,
): Response {
	const headers = new Headers(
		pageHeaders({
			cache: "no-store",
			images: true,
			forms: providerHeaders ? "any" : "none",
			vary: PREFERENCE_VARY,
		}),
	);
	for (const [name, value] of providerHeaders ?? []) {
		const lower = name.toLowerCase();
		if (lower === "set-cookie" || lower === "content-security-policy")
			headers.append(name, value);
		else headers.set(name, value);
	}
	return new Response(html, { status, headers });
}

/**
 * Render the memory consent page for one parsed request to `<origin>/memory`.
 *
 * The scopes other than `owner:memory` must form one row of the issuance matrix, else `400`.
 * The page does not show `owner:memory`, and the grant does not get it. A recall or adapter request
 * must carry exactly one `vaultwire_remote` that normalizes. Otherwise the page shows the
 * refusal with no form and status `400`, and no provider consent starts. The hidden remote
 * field holds the credential-free `https://<display>` form, never the raw remote.
 */
async function memoryConsentResponse(
	env: Env,
	configuration: ConsentConfiguration,
	ownerSubject: string,
	request: Request,
	authRequest: ParsedAuthRequest,
	description: ConsentDescription,
	api: OAuthConsentApi,
): Promise<Response> {
	const requested = withoutOwnerScope(authRequest.scope);
	const role = memoryRoleForScopes(requested);
	if (role === null)
		return new Response("Invalid authorization request", { status: 400 });
	const base = {
		...readPagePreferences(request.headers),
		clientName: description.clientName,
		clientId: description.clientId,
		host: new URL(configuration.origin).host,
		redirectUri: description.redirectUri,
		role,
		scopes: requested,
		aliasProject: null,
		projects: [],
	};
	if (role === "importer") {
		const consent = await api.beginConsent(authRequest);
		return consentHtml(
			renderMemoryConsentPage({
				...base,
				remoteDisplay: null,
				remote: null,
				handle: consent.handle,
				refusal: null,
			}),
			200,
			consent.headers,
		);
	}
	const remotes = new URL(request.url).searchParams.getAll(
		MEMORY_REMOTE_PARAMETER,
	);
	const normalized =
		remotes.length === 1 ? normalizeGitRemote(remotes[0] ?? "") : null;
	const registry = configuredVault(env, configuration);
	const choices =
		normalized?.ok === true
			? await registry.memoryBindingChoices(ownerSubject, remotes[0] ?? "")
			: null;
	if (normalized?.ok !== true || choices === null)
		return consentHtml(
			renderMemoryConsentPage({
				...base,
				remoteDisplay: null,
				remote: null,
				handle: null,
				refusal: normalized === null ? "remote_count" : "remote_unsupported",
			}),
			400,
		);
	const consent = await api.beginConsent(authRequest);
	return consentHtml(
		renderMemoryConsentPage({
			...base,
			remoteDisplay: normalized.remote.display,
			remote: `https://${normalized.remote.display}`,
			aliasProject: choices.alias
				? {
						projectId: choices.alias.project_id,
						displayPath: choices.alias.display_path,
					}
				: null,
			projects: choices.projects
				.filter((project) => project.state === "active")
				.map((project) => ({
					projectId: project.project_id,
					displayPath: project.display_path,
				})),
			handle: consent.handle,
			refusal: null,
		}),
		200,
		consent.headers,
	);
}

/**
 * Complete one approved memory consent. The scopes come from the request without
 * `owner:memory`, not from the form, because a role is one fixed row of the issuance matrix. The form carries the remote and the
 * project choice (`new` or a project ID) for project roles, and neither for the importer.
 * The Vault writes the enrollment before the provider issues a code. A refusal returns `400`
 * and issues nothing.
 */
async function approveMemoryConsent(
	env: Env,
	configuration: ConsentConfiguration,
	ownerSubject: string,
	request: Request,
	consent: ApprovedConsent,
	form: FormData,
	api: OAuthConsentApi,
): Promise<Response> {
	const granted = withoutOwnerScope(consent.request.scope);
	const role = memoryRoleForScopes(granted);
	const remotes = form.getAll("memory_remote");
	const projects = form.getAll("memory_project");
	if (
		role === null ||
		(role === "importer"
			? remotes.length !== 0 || projects.length !== 0
			: remotes.length !== 1 ||
				projects.length !== 1 ||
				typeof remotes[0] !== "string" ||
				typeof projects[0] !== "string")
	)
		return new Response("Invalid consent", { status: 400 });
	const registered = await api.lookupClient(consent.request.clientId);
	const { name, kind } = deriveClientIdentity({
		redirectUris: registered?.redirectUris ?? [],
		clientName: registered?.clientName,
		platform: {
			secChUaPlatform: request.headers.get("sec-ch-ua-platform"),
			userAgent: request.headers.get("user-agent"),
		},
	});
	const registry = configuredVault(env, configuration);
	const fence = await registry.beginClientConsent(
		ownerSubject,
		consent.request.clientId,
		name,
		kind,
	);
	const project = projects[0];
	const enrollmentRequest = MemoryEnrollmentRequestSchema.safeParse({
		owner_subject: ownerSubject,
		client_id: consent.request.clientId,
		consent_id: fence.consent_id,
		role,
		...(role === "importer"
			? {}
			: {
					remote: remotes[0],
					project:
						project === "new"
							? { kind: "new" }
							: { kind: "existing", project_id: project },
				}),
	});
	if (!enrollmentRequest.success)
		return new Response("Invalid consent", {
			status: 400,
			headers: { "cache-control": "no-store" },
		});
	const enrollment = await registry.enrollMemoryClient(enrollmentRequest.data);
	if (!enrollment.ok)
		return new Response(`Memory binding refused: ${enrollment.reason}`, {
			status: 400,
			headers: { "cache-control": "no-store" },
		});
	const ownerIdentity = await deriveProviderUserId(
		ownerSubject,
		configuration.origin,
	);
	const result = await api.completeAuthorization({
		request: consent.request,
		userId: ownerIdentity,
		metadata: { client_name: name },
		revokeExistingGrants: false,
		scope: granted,
		props: {
			client_id: consent.request.clientId,
			generation: fence.generation,
			consent_id: fence.consent_id,
		},
	});
	return new Response(null, {
		status: 302,
		headers: new Headers([
			["location", result.redirectTo],
			["cache-control", "no-store"],
			...consent.headers,
		]),
	});
}

/**
 * Whether one owner console authorization targets a plugin client: the request redirect and
 * every registered redirect are the plugin callback. Any client can register that callback, so
 * this is not authority by itself. Only the Obsidian app receives the code, and PKCE binds the
 * code to the app that started the request.
 */
async function isPluginClient(
	api: OAuthConsentApi,
	clientId: string,
	redirectUri: string,
): Promise<boolean> {
	if (redirectUri !== DEVICE_CALLBACK_URI) return false;
	const registered = await api.lookupClient(clientId);
	const redirects = registered?.redirectUris ?? [];
	return (
		redirects.length > 0 &&
		redirects.every((redirect) => redirect === DEVICE_CALLBACK_URI)
	);
}

/**
 * Render the owner console consent page. The request must name `<origin>/console`, ask for
 * exactly `owner:memory`, and come from a plugin client. Otherwise it returns `400` and no
 * provider consent starts. `request` gives only the theme and the language of the page.
 */
async function ownerConsentResponse(
	origin: string,
	authRequest: ParsedAuthRequest,
	description: ConsentDescription,
	api: OAuthConsentApi,
	request: Request,
): Promise<Response> {
	if (
		authRequest.resource !== `${origin}${CONSOLE_RESOURCE_PATH}` ||
		!isOwnerScopeSet(authRequest.scope) ||
		!(await isPluginClient(api, authRequest.clientId, authRequest.redirectUri))
	)
		return new Response("Invalid authorization request", {
			status: 400,
			headers: { "cache-control": "no-store" },
		});
	const consent = await api.beginConsent(authRequest);
	return consentHtml(
		renderOwnerConsentPage({
			...readPagePreferences(request.headers),
			clientName: description.clientName,
			clientId: description.clientId,
			host: new URL(origin).host,
			redirectUri: description.redirectUri,
			requestedOn: null,
			handle: consent.handle,
			minutes: MEMORY_OWNER_TOKEN_TTL_SECONDS / 60,
		}),
		200,
		consent.headers,
	);
}

/**
 * Complete one approved owner console consent. It checks the scope and the plugin client again,
 * then records the consent at the current client generation. So the device vault grant of the
 * same client stays valid. The stored client name and kind do not change, so an owner login
 * does not rename the plugin device. The scope comes from the request, never from the form.
 */
async function approveOwnerConsent(
	env: Env,
	configuration: ConsentConfiguration,
	ownerSubject: string,
	request: Request,
	consent: ApprovedConsent,
	api: OAuthConsentApi,
): Promise<Response> {
	if (
		!isMemoryEnabled(env) ||
		!isOwnerScopeSet(consent.request.scope) ||
		!(await isPluginClient(
			api,
			consent.request.clientId,
			consent.request.redirectUri,
		))
	)
		return new Response("Invalid consent", {
			status: 400,
			headers: { "cache-control": "no-store" },
		});
	const registered = await api.lookupClient(consent.request.clientId);
	const { name, kind } = deriveClientIdentity({
		redirectUris: registered?.redirectUris ?? [],
		clientName: registered?.clientName,
		platform: {
			secChUaPlatform: request.headers.get("sec-ch-ua-platform"),
			userAgent: request.headers.get("user-agent"),
		},
	});
	const fence = await configuredVault(
		env,
		configuration,
	).beginOwnerClientConsent(ownerSubject, consent.request.clientId, name, kind);
	const result = await api.completeAuthorization({
		request: consent.request,
		userId: await deriveProviderUserId(ownerSubject, configuration.origin),
		metadata: { client_name: name },
		revokeExistingGrants: false,
		scope: ["owner:memory"],
		props: {
			client_id: consent.request.clientId,
			generation: fence.generation,
			consent_id: fence.consent_id,
		},
	});
	return new Response(null, {
		status: 302,
		headers: new Headers([
			["location", result.redirectTo],
			["cache-control", "no-store"],
			...consent.headers,
		]),
	});
}

/** Calls kept back during the token phase so both grant-record deletes always fit. */
const GRANT_RECORD_DELETE_CALLS = 2;

/**
 * Adapt provider KV token cleanup to one bounded pass per owner request.
 *
 * Workers KV `list` is eventually consistent. A deleted or expired token key can stay
 * listed for a long time after `delete`. So one pass deletes each listed name once.
 * A listing of only names that the pass deleted counts as empty. Leftover or
 * late tokens stay unusable: durable `revoked_grants` denies them, and access tokens
 * expire by their KV TTL.
 *
 * Throws when `env.OAUTH_KV` is missing.
 */
export function createProviderGrantCleanup(env: Env): ProviderGrantCleanup {
	const kv = env.OAUTH_KV;
	if (!kv) throw new Error("OAuth KV is not configured");
	return {
		minimumStepCalls: 4,
		/**
		 * Delete every listed token of both provider user IDs, then both grant records.
		 *
		 * The pass covers two user IDs: the raw owner subject and the opaque `oab1_` ID.
		 * For each, it lists `token:<userId>:<grantId>:` page by page. It deletes each
		 * name that this call has not deleted yet. It lists again until a full listing
		 * holds no new name. Then it deletes `grant:<userId>:<grantId>` for both IDs.
		 *
		 * Each list and delete spends one call. The token phase stops when only two calls
		 * remain, and the step returns false without completion. A later revoke starts a
		 * new pass. KV and origin errors propagate to the caller.
		 */
		async cleanupStep(
			grantId: string,
			ownerSubject: string,
			budget: OwnerCleanupExternalCallBudget,
		): Promise<boolean> {
			if (budget.remainingCalls < 4) return false;
			const origin = env.SERVICE_ORIGIN;
			if (!origin) throw new Error("OAuth service origin is not configured");
			const opaqueUserId = await deriveProviderUserId(ownerSubject, origin);
			const deleted = new Set<string>();
			/** Spend one call only while the grant-record deletes still fit after it. */
			const spendTokenPhaseCall = (): boolean => {
				if (budget.remainingCalls <= GRANT_RECORD_DELETE_CALLS) return false;
				budget.remainingCalls -= 1;
				return true;
			};
			for (const userId of [ownerSubject, opaqueUserId]) {
				const prefix = `token:${userId}:${grantId}:`;
				let foundNewName = true;
				while (foundNewName) {
					foundNewName = false;
					let cursor: string | undefined;
					do {
						if (!spendTokenPhaseCall()) return false;
						const page = await kv.list({ prefix, cursor });
						for (const { name } of page.keys) {
							if (deleted.has(name)) continue;
							if (!spendTokenPhaseCall()) return false;
							await kv.delete(name);
							deleted.add(name);
							foundNewName = true;
						}
						cursor = page.list_complete ? undefined : page.cursor;
					} while (cursor);
				}
			}
			for (const userId of [ownerSubject, opaqueUserId]) {
				budget.remainingCalls -= 1;
				await kv.delete(`grant:${userId}:${grantId}`);
			}
			return true;
		},
	};
}

/** Read the authenticated context added only by the provider's validated API handler. */
export function readVerifiedAuthorization(
	request: Request,
): AuthorizationContext | null {
	const serialized = request.headers.get(CONTEXT_HEADER);
	if (!serialized) return null;
	try {
		const parsed: unknown = JSON.parse(serialized);
		return AuthorizationContextSchema.safeParse(parsed).data ?? null;
	} catch {
		return null;
	}
}

/** Read the memory context added only by the memory resource's validated handler. */
export function readVerifiedMemoryAuthorization(
	request: Request,
): MemoryAuthorizationContext | null {
	const serialized = request.headers.get(MEMORY_CONTEXT_HEADER);
	if (!serialized) return null;
	try {
		const parsed: unknown = JSON.parse(serialized);
		return MemoryAuthorizationContextSchema.safeParse(parsed).data ?? null;
	} catch {
		return null;
	}
}

/** Read the owner context added only by the owner console resource's validated handler. */
export function readVerifiedOwnerAuthorization(
	request: Request,
): MemoryOwnerAuthorizationContext | null {
	const serialized = request.headers.get(OWNER_CONTEXT_HEADER);
	if (!serialized) return null;
	try {
		const parsed: unknown = JSON.parse(serialized);
		return MemoryOwnerAuthorizationContextSchema.safeParse(parsed).data ?? null;
	} catch {
		return null;
	}
}

/** Fetch entry of the composed OAuth Worker: one request in, one response out. */
export interface OAuthWorker {
	/** Route one same-origin request to the authorization server, a resource, or the default handler. */
	fetch(
		request: Request,
		env: Env,
		context: ExecutionContext,
	): Promise<Response>;
}

/**
 * Compose the authorization server and its protected resources in one Worker.
 *
 * With memory enabled and `memoryApi` given, a third resource `<origin>/memory` serves
 * `/memory` and its metadata. Its handler builds a memory context, which never parses as a
 * vault context, and reaches only `memoryApi`. Without it, those paths take the existing
 * routes, which answer `404`.
 *
 * Routing is by path, not by token: `/mcp` and its metadata go only to the `<origin>/mcp`
 * resource, and `/v1` and the root metadata go only to the origin resource. Every other
 * path under the protected-resource metadata prefix also goes to the origin resource,
 * which answers `404`. The origin
 * resource would cover `/mcp` by path descent, so this routing is what keeps an origin
 * token out of MCP. Each resource asks the authorization server to validate the token for
 * its own resource, and the library refuses a token bound to the other one with `401`.
 * With `transferApi` given, `/v1/uploads/<token>` and `/v1/downloads/<token>` skip the origin
 * resource and reach `transferApi` without any verified context header: the request's own
 * context headers are removed, and a presented bearer token is ignored. Every other `/v1`
 * path still needs a valid origin-resource bearer token.
 * Token, registration, and authorization-server metadata go to the authorization server.
 * Every other path goes to `defaultHandler`. A validated request reaches `api` with the
 * verified context header only after the durable registry confirms the grant.
 *
 * Returns `null` when the authorization server options cannot be built.
 */
export function createOAuthWorker(
	env: Env,
	api: ExportedHandler<Env>,
	defaultHandler: ExportedHandler<Env>,
	memoryApi?: ExportedHandler<Env>,
	consoleApi?: ExportedHandler<Env>,
	transferApi?: ExportedHandler<Env>,
): OAuthWorker | null {
	/** Confirm the durable grant and hand the verified context to the REST and MCP routes. */
	const apiHandler: OAuthResourceHandler<Env, unknown> = {
		fetch: async (request, bindings, context) => {
			const enriched = context as ExecutionContext & {
				props?: unknown;
				auth?: unknown;
			};
			const props = enriched.props as
				| { client_id?: unknown; grant_id?: unknown }
				| undefined;
			const auth = enriched.auth as
				| { clientId?: unknown; scope?: unknown }
				| undefined;
			const scopes = Array.isArray(auth?.scope) ? auth.scope : [];
			const identity = AuthorizationContextSchema.safeParse({
				client_id: props?.client_id ?? auth?.clientId,
				grant_id: props?.grant_id,
				scopes,
			});
			if (!identity.success)
				return Promise.resolve(new Response("Unauthorized", { status: 401 }));
			const objectName = bindings.VAULT_OBJECT_NAME;
			if (!objectName)
				return Promise.resolve(new Response("Unauthorized", { status: 401 }));
			const registry = bindings.VAULTS.get(
				bindings.VAULTS.idFromName(objectName),
			);
			if (
				!(await registry.hasRegisteredGrant(
					identity.data.client_id,
					identity.data.grant_id,
				))
			)
				return Promise.resolve(new Response("Unauthorized", { status: 401 }));
			const headers = new Headers(request.headers);
			headers.set(CONTEXT_HEADER, JSON.stringify(identity.data));
			const trustedRequest = new Request(request, { headers } as RequestInit);
			const handler = api.fetch;
			if (!handler)
				return Promise.resolve(
					new Response("REST handler is unavailable", { status: 500 }),
				);
			return handler(
				trustedRequest as Parameters<typeof handler>[0],
				bindings,
				context,
			);
		},
	};
	const options = createAuthorizationServerOptions(env);
	if (!options) return null;
	const server = new OAuthAuthorizationServer(options);
	const origin = options.issuer;
	const serverPaths = authorizationServerPaths(options);
	/** Validate a bearer token for the asking resource through the local authorization server. */
	const validateToken = (bindings: Env) => (resource: string, token: string) =>
		server.validateToken(resource, token, bindings);
	const vault = new OAuthResourceServer<Env>({
		resourceMetadata: {
			resource: origin,
			authorization_servers: [origin],
			resource_name: "Vaultwire",
		},
		requiredScopes: [...SCOPES],
		validateToken,
		handler: apiHandler,
	});
	/** Confirm the durable grant and hand only a memory context to the memory routes. */
	const memoryHandler: OAuthResourceHandler<Env, unknown> = {
		fetch: async (request, bindings, context) => {
			const enriched = context as ExecutionContext & {
				props?: unknown;
				auth?: unknown;
			};
			const props = enriched.props as
				| { client_id?: unknown; grant_id?: unknown }
				| undefined;
			const auth = enriched.auth as
				| { clientId?: unknown; scope?: unknown }
				| undefined;
			const identity = MemoryAuthorizationContextSchema.safeParse({
				client_id: props?.client_id ?? auth?.clientId,
				grant_id: props?.grant_id,
				scopes: Array.isArray(auth?.scope) ? auth.scope : [],
			});
			const objectName = bindings.VAULT_OBJECT_NAME;
			const handler = memoryApi?.fetch;
			if (!identity.success || !objectName || !handler)
				return new Response("Unauthorized", { status: 401 });
			const registry = bindings.VAULTS.get(
				bindings.VAULTS.idFromName(objectName),
			);
			if (
				!(await registry.hasRegisteredGrant(
					identity.data.client_id,
					identity.data.grant_id,
				))
			)
				return new Response("Unauthorized", { status: 401 });
			const headers = new Headers(request.headers);
			headers.delete(CONTEXT_HEADER);
			headers.set(MEMORY_CONTEXT_HEADER, JSON.stringify(identity.data));
			const trustedRequest = new Request(request, { headers } as RequestInit);
			return handler(
				trustedRequest as Parameters<typeof handler>[0],
				bindings,
				context,
			);
		},
	};
	const memory =
		isMemoryEnabled(env) && memoryApi
			? new OAuthResourceServer<Env>({
					resourceMetadata: {
						resource: `${origin}${MEMORY_RESOURCE_PATH}`,
						authorization_servers: [origin],
						resource_name: "Vaultwire Memory",
					},
					// The provider only advertises these scopes, in the metadata and the 401
					// challenge. It does not enforce them. So an adapter can ask for both, and the
					// memory routes still require `memory:recall` themselves.
					requiredScopes: ["memory:recall", "memory:capture"],
					validateToken,
					handler: memoryHandler,
				})
			: null;
	/**
	 * Confirm that the token's grant is the current owner grant of its client and that the Vault
	 * holds no revocation for it, then hand only an owner context to the owner console routes.
	 * The revocation row decides, so a revoked plugin client fails before provider KV cleanup.
	 */
	const consoleHandler: OAuthResourceHandler<Env, unknown> = {
		fetch: async (request, bindings, context) => {
			const enriched = context as ExecutionContext & {
				props?: unknown;
				auth?: unknown;
			};
			const props = enriched.props as
				| { client_id?: unknown; grant_id?: unknown }
				| undefined;
			const auth = enriched.auth as
				| { clientId?: unknown; scope?: unknown }
				| undefined;
			const identity = MemoryOwnerAuthorizationContextSchema.safeParse({
				client_id: props?.client_id ?? auth?.clientId,
				grant_id: props?.grant_id,
				scopes: Array.isArray(auth?.scope) ? auth.scope : [],
			});
			const objectName = bindings.VAULT_OBJECT_NAME;
			const handler = consoleApi?.fetch;
			if (!identity.success || !objectName || !handler)
				return new Response("Unauthorized", { status: 401 });
			const registry = bindings.VAULTS.get(
				bindings.VAULTS.idFromName(objectName),
			);
			if (
				!(await registry.hasCurrentOwnerGrant(
					identity.data.client_id,
					identity.data.grant_id,
				))
			)
				return new Response("Unauthorized", { status: 401 });
			const headers = new Headers(request.headers);
			headers.delete(CONTEXT_HEADER);
			headers.delete(MEMORY_CONTEXT_HEADER);
			headers.set(OWNER_CONTEXT_HEADER, JSON.stringify(identity.data));
			const trustedRequest = new Request(request, { headers } as RequestInit);
			return handler(
				trustedRequest as Parameters<typeof handler>[0],
				bindings,
				context,
			);
		},
	};
	const ownerConsole =
		isMemoryEnabled(env) && consoleApi
			? new OAuthResourceServer<Env>({
					resourceMetadata: {
						resource: `${origin}${CONSOLE_RESOURCE_PATH}`,
						authorization_servers: [origin],
						resource_name: "Vaultwire Owner Console",
					},
					requiredScopes: [...OWNER_SCOPES],
					validateToken,
					handler: consoleHandler,
				})
			: null;
	const mcp = new OAuthResourceServer<Env>({
		resourceMetadata: {
			resource: `${origin}${MCP_RESOURCE_PATH}`,
			authorization_servers: [origin],
			resource_name: "Vaultwire MCP",
		},
		requiredScopes: [...SCOPES],
		validateToken,
		handler: apiHandler,
	});
	return {
		/** Dispatch by path so each resource sees only its own routes and metadata. */
		async fetch(request, bindings, context) {
			const { pathname } = new URL(request.url);
			if (
				ownerConsole &&
				(isPathWithin(pathname, CONSOLE_RESOURCE_PATH) ||
					pathname ===
						`${PROTECTED_RESOURCE_METADATA_PATH}${CONSOLE_RESOURCE_PATH}`)
			)
				return ownerConsole.fetch(request, bindings, context);
			if (
				memory &&
				(isPathWithin(pathname, MEMORY_RESOURCE_PATH) ||
					pathname ===
						`${PROTECTED_RESOURCE_METADATA_PATH}${MEMORY_RESOURCE_PATH}`)
			)
				return memory.fetch(request, bindings, context);
			if (
				isPathWithin(pathname, MCP_RESOURCE_PATH) ||
				pathname === `${PROTECTED_RESOURCE_METADATA_PATH}${MCP_RESOURCE_PATH}`
			)
				return mcp.fetch(request, bindings, context);
			const transfer = transferApi?.fetch;
			if (
				transfer &&
				TRANSFER_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))
			) {
				const headers = new Headers(request.headers);
				headers.delete(CONTEXT_HEADER);
				headers.delete(MEMORY_CONTEXT_HEADER);
				headers.delete(OWNER_CONTEXT_HEADER);
				return transfer(
					new Request(request, { headers } as RequestInit) as Parameters<
						typeof transfer
					>[0],
					bindings,
					context,
				);
			}
			if (
				isPathWithin(pathname, SYNC_API_PATH) ||
				isPathWithin(pathname, PROTECTED_RESOURCE_METADATA_PATH)
			)
				return vault.fetch(request, bindings, context);
			if (serverPaths.includes(pathname))
				return server.fetch(request, bindings, context);
			const fallback = defaultHandler.fetch;
			if (!fallback) return new Response("Not found", { status: 404 });
			return fallback(
				request as Parameters<typeof fallback>[0],
				bindings,
				context,
			);
		},
	};
}
