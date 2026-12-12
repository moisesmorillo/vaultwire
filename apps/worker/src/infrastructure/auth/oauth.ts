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
import { renderConsentPage } from "@worker/transport/owner-pages/consent";
import { Hono } from "hono";

/** OAuth scope vocabulary accepted by this resource. */
const SCOPES = VaultScopeSchema.options;

/** Internal request field added only after provider token validation. */
const CONTEXT_HEADER = "X-OAB-Verified-Authorization";

/**
 * Path of the MCP protected resource below the service origin. A token for
 * `<origin>/mcp` is valid only on `/mcp`, and an origin token is valid only on `/v1`.
 * Keep it equal to the challenge path in `transport/mcp-http.ts`.
 */
const MCP_RESOURCE_PATH = "/mcp";

/** Path prefix of the plugin sync API, protected by the origin resource. */
const SYNC_API_PATH = "/v1";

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

/** Escape untrusted OAuth metadata before placing it in consent markup. */
function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => {
		const entities: Record<string, string> = {
			"&": "&amp;",
			"<": "&lt;",
			">": "&gt;",
			'"': "&quot;",
			"'": "&#39;",
		};
		return entities[character] ?? character;
	});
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
	return {
		issuer: serviceOrigin,
		resources: [serviceOrigin, `${serviceOrigin}${MCP_RESOURCE_PATH}`],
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
		scopesSupported: [...SCOPES],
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
			env: callbackEnv,
		}) => {
			if (grantType !== "authorization_code" && grantType !== "refresh_token") {
				throw new Error("Unsupported grant type");
			}
			if (scope.some((item) => !(SCOPES as readonly string[]).includes(item))) {
				throw new Error("Unknown scope");
			}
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
			const accepted = await registry.registerClientGrant({
				owner_subject: ownerSubject,
				client_id: clientId,
				grant_id: grantId,
				generation,
				consent_id: consentId,
			});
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
			};
		},
	};
}

/**
 * Render Access-protected consent and complete or decline the provider request.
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
					(scope) => !(SCOPES as readonly string[]).includes(scope),
				)
			)
				return context.text("Invalid authorization request", 400);
			const description = await api.describeConsent(authRequest);
			const consent = await api.beginConsent(authRequest);
			const html = renderConsentPage({
				clientName: escapeHtml(description.clientName),
				host: escapeHtml(new URL(context.env.SERVICE_ORIGIN).host),
				redirectUri: escapeHtml(description.redirectUri),
				requestedOn: null,
				scopes: description.scope.map(escapeHtml),
				handle: escapeHtml(consent.handle),
			});
			return new Response(html, {
				headers: new Headers([
					["content-type", "text/html; charset=utf-8"],
					["cache-control", "no-store"],
					...consent.headers,
				]),
			});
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
	return app;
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
 * Compose the authorization server and its two protected resources in one Worker.
 *
 * Routing is by path, not by token: `/mcp` and its metadata go only to the `<origin>/mcp`
 * resource, and `/v1` and the root metadata go only to the origin resource. Every other
 * path under the protected-resource metadata prefix also goes to the origin resource,
 * which answers `404`. The origin
 * resource would cover `/mcp` by path descent, so this routing is what keeps an origin
 * token out of MCP. Each resource asks the authorization server to validate the token for
 * its own resource, and the library refuses a token bound to the other one with `401`.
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
				isPathWithin(pathname, MCP_RESOURCE_PATH) ||
				pathname === `${PROTECTED_RESOURCE_METADATA_PATH}${MCP_RESOURCE_PATH}`
			)
				return mcp.fetch(request, bindings, context);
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
