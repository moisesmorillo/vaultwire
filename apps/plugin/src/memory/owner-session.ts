import {
	base64Url,
	discoverAuthorizationServer,
	parseServiceOrigin,
} from "@plugin/auth/device-session";
import type {
	OAuthTransport,
	OAuthTransportResponse,
} from "@plugin/infrastructure/oauth-transport";
import {
	DEVICE_CALLBACK_URI,
	DeviceTokenResponseSchema,
	MEMORY_OWNER_TOKEN_TTL_SECONDS,
	OwnerScopeSchema,
} from "@vaultwire/protocol";

/** Path of the owner console protected resource below the service origin. */
const CONSOLE_PATH = "/console";
/** Path prefix of every owner console API route. */
const CONSOLE_API_PREFIX = "/console/v1/";
/** Maximum in-memory lifetime of one owner consent that waits for its callback. */
const CONSENT_LIFETIME_MS = 10 * 60 * 1000;

/**
 * Owner console token response. It is the device token response without the refresh token,
 * because the console grant has none. A returned scope must be exactly `owner:memory`.
 */
const OwnerTokenResponseSchema = DeviceTokenResponseSchema.omit({
	refresh_token: true,
}).refine(
	(token) =>
		token.scope === undefined ||
		token.scope === OwnerScopeSchema.options.join(" "),
	{ message: "owner token scope must be owner:memory" },
);

/** Starts one timer and returns the function that cancels it. Delay in milliseconds. */
export type OwnerTimer = (callback: () => void, delayMs: number) => () => void;

/** Timer of the host runtime. */
const runtimeTimer: OwnerTimer = (callback, delayMs) => {
	const handle = setTimeout(callback, delayMs);
	return () => clearTimeout(handle);
};

/**
 * Safe state of the owner session: no token, a consent that waits for its browser callback,
 * or a live owner token.
 */
export type OwnerSessionStatus = "signed_out" | "approving" | "approved";

/** The owner session has no live token, or the device has no client to approve with. */
export class OwnerSessionUnavailableError extends Error {
	/** Creates one fixed error without any token or provider detail. */
	constructor() {
		super("Owner access is not approved");
		this.name = "OwnerSessionUnavailableError";
	}
}

/** Host effects of the owner session. None of them stores data. */
export interface OwnerSessionHost {
	/** Same-origin transport for OAuth metadata, the code exchange and console calls. */
	readonly transport: OAuthTransport;
	/** Returns the client ID of the connected device, or `null` when the device is not connected. */
	getClientId(): string | null;
	/** Opens the constructed authorization URL in the external browser. */
	openBrowser(url: string): void;
	/** Publishes the new safe status, for example to refresh the memory view. */
	statusChanged(status: OwnerSessionStatus): void;
	/**
	 * Records the state of one owner consent until `expiresAt` (Unix milliseconds). The callback
	 * router uses it to drop a late owner callback that no session claims, so the callback never
	 * reaches the device session.
	 */
	rememberConsentState(state: string, expiresAt: number): void;
}

/** In-memory proof of one owner consent that waits for its browser callback. */
interface PendingOwnerConsent {
	/** Device client that the consent names. */
	clientId: string;
	/** One-time PKCE secret. It leaves memory only in the token request. */
	verifier: string;
	/** Random browser round-trip value. The callback router matches on it. */
	state: string;
	/** Discovery issuer, which a callback `iss` value must equal. */
	issuer: string;
	/** Discovery-validated token endpoint for the code exchange. */
	tokenEndpoint: string;
	/** Absolute expiry in milliseconds from the injected clock. */
	expiresAt: number;
	/** Session generation that fences close and a later approval. */
	generation: number;
}

/** Owner console access token, held in memory only. */
interface OwnerToken {
	/** Bearer token for `/console` routes only. */
	accessToken: string;
	/** Absolute expiry in milliseconds from the injected clock. */
	expiresAt: number;
}

/**
 * Owns the owner console credential of one plugin lifecycle (OAB-76.6, decision D1 option A).
 * It runs a separate PKCE consent for the resource `<origin>/console` with the scope
 * `owner:memory`, and it reuses the client ID of the connected device. The pending consent and
 * the token live in this object only: no method writes them to plugin data, local storage or the
 * device credential store. The token has no refresh. After expiry, or after a `401`, the owner
 * approves again in the browser.
 */
export class OwnerSession {
	private pending: PendingOwnerConsent | null = null;
	private token: OwnerToken | null = null;
	/** Cancels the expiry timer of the live token, or `null` without a live token. */
	private cancelExpiry: (() => void) | null = null;
	private generation = 0;
	private closed = false;
	private readonly serviceOrigin: string;

	/**
	 * Validates one canonical HTTPS service origin. Throws for any other URL. `timer` drops the
	 * token at its expiry, so the memory view asks for approval again without a request.
	 */
	constructor(
		serviceUrl: string,
		private readonly host: OwnerSessionHost,
		private readonly now: () => number = Date.now,
		private readonly timer: OwnerTimer = runtimeTimer,
	) {
		this.serviceOrigin = parseServiceOrigin(serviceUrl);
	}

	/** Returns the current safe status. An expired token or consent reads as signed out. */
	status(): OwnerSessionStatus {
		if (this.closed) return "signed_out";
		if (this.token && this.now() < this.token.expiresAt) return "approved";
		if (this.pending && this.now() < this.pending.expiresAt) return "approving";
		return "signed_out";
	}

	/**
	 * Starts one owner consent in the browser and returns its authorization URL.
	 * Throws `OwnerSessionUnavailableError` when the device is not connected, and a fixed error
	 * when discovery fails. A live token stays until the new consent completes.
	 */
	async approve(): Promise<string> {
		this.assertOpen();
		const clientId = this.host.getClientId();
		if (!clientId) throw new OwnerSessionUnavailableError();
		const generation = ++this.generation;
		this.pending = null;
		try {
			const discovery = await discoverAuthorizationServer(
				this.host.transport,
				this.serviceOrigin,
			);
			this.assertCurrent(generation);
			const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
			const state = base64Url(crypto.getRandomValues(new Uint8Array(32)));
			const challenge = base64Url(
				new Uint8Array(
					await crypto.subtle.digest(
						"SHA-256",
						new TextEncoder().encode(verifier),
					),
				),
			);
			this.assertCurrent(generation);
			const expiresAt = this.now() + CONSENT_LIFETIME_MS;
			this.pending = {
				clientId,
				verifier,
				state,
				issuer: discovery.issuer,
				tokenEndpoint: discovery.token_endpoint,
				expiresAt,
				generation,
			};
			this.host.rememberConsentState(state, expiresAt);
			const authorization = new URL(discovery.authorization_endpoint);
			for (const [key, value] of Object.entries({
				response_type: "code",
				client_id: clientId,
				redirect_uri: DEVICE_CALLBACK_URI,
				scope: OwnerScopeSchema.options.join(" "),
				state,
				code_challenge: challenge,
				code_challenge_method: "S256",
				resource: this.consoleResource(),
			}))
				authorization.searchParams.set(key, value);
			const url = authorization.toString();
			this.publish();
			try {
				this.host.openBrowser(url);
			} catch {
				// The memory view keeps the approval state. The owner can start again.
			}
			return url;
		} catch {
			if (generation === this.generation && !this.closed) {
				this.pending = null;
				this.publish();
			}
			throw new Error("Could not start owner approval");
		}
	}

	/**
	 * Reports whether one callback belongs to the pending owner consent. The shared callback
	 * route sends a callback here only when this returns `true`, else to the device session.
	 */
	claims(params: Record<string, string>): boolean {
		return (
			!this.closed &&
			this.pending !== null &&
			this.pending.generation === this.generation &&
			typeof params.state === "string" &&
			params.state === this.pending.state
		);
	}

	/**
	 * Completes the pending owner consent: checks expiry, state, issuer and approval, then
	 * exchanges the code for an owner token at the console resource. The token stays in memory.
	 * Throws a fixed error on any failure and leaves the session signed out.
	 */
	async callback(params: Record<string, string>): Promise<void> {
		this.assertOpen();
		const pending = this.pending;
		if (!pending || !this.claims(params))
			throw new Error("No matching owner approval");
		this.pending = null;
		const generation = pending.generation;
		try {
			if (this.now() >= pending.expiresAt)
				throw new Error("Owner approval is expired");
			if (params.iss && params.iss !== pending.issuer)
				throw new Error("Owner approval issuer is invalid");
			if (!params.code || params.error)
				throw new Error("Owner approval was not given");
			const form = new URLSearchParams({
				grant_type: "authorization_code",
				client_id: pending.clientId,
				code: params.code,
				redirect_uri: DEVICE_CALLBACK_URI,
				code_verifier: pending.verifier,
				resource: this.consoleResource(),
			});
			const issuedAt = this.now();
			const response = OwnerTokenResponseSchema.parse(
				await this.host.transport.request(pending.tokenEndpoint, {
					method: "POST",
					contentType: "application/x-www-form-urlencoded",
					body: form.toString(),
				}),
			);
			this.assertCurrent(generation);
			const lifeMs =
				Math.min(response.expires_in, MEMORY_OWNER_TOKEN_TTL_SECONDS) * 1000;
			this.cancelExpiry?.();
			const token: OwnerToken = {
				accessToken: response.access_token,
				expiresAt: issuedAt + lifeMs,
			};
			this.token = token;
			this.cancelExpiry = this.timer(() => {
				if (this.token === token) this.dropToken();
			}, lifeMs);
			this.publish();
		} catch {
			if (generation === this.generation && !this.closed) this.publish();
			throw new Error("Owner approval failed");
		}
	}

	/**
	 * Sends one request to an owner console API route with the owner token.
	 * Throws `OwnerSessionUnavailableError` when no live token exists, and a plain error for a
	 * path outside `/console/v1/`. A `401` response drops the token, and the caller gets it.
	 */
	async request(
		path: string,
		options: { method?: string; body?: string } = {},
	): Promise<OAuthTransportResponse> {
		this.assertOpen();
		const url = new URL(path, this.serviceOrigin);
		if (
			url.origin !== this.serviceOrigin ||
			!url.pathname.startsWith(CONSOLE_API_PREFIX)
		)
			throw new Error("Owner request must use an owner console route");
		const token = this.token;
		if (!token || this.now() >= token.expiresAt) {
			this.dropToken();
			throw new OwnerSessionUnavailableError();
		}
		const requestResponse = this.host.transport.requestResponse;
		if (!requestResponse)
			throw new Error("Safe response transport is unavailable");
		const response = await requestResponse.call(
			this.host.transport,
			url.toString(),
			{
				method: options.method ?? "GET",
				body: options.body,
				contentType:
					options.body === undefined ? undefined : "application/json",
				headers: { authorization: `Bearer ${token.accessToken}` },
			},
		);
		if (response.status === 401 && this.token === token) this.dropToken();
		return response;
	}

	/** Drops the pending consent and the token, and refuses every later call. */
	close(): void {
		this.closed = true;
		this.generation += 1;
		this.pending = null;
		this.token = null;
		this.cancelExpiry?.();
		this.cancelExpiry = null;
	}

	/** Returns the canonical URI of the owner console protected resource. */
	private consoleResource(): string {
		return `${this.serviceOrigin}${CONSOLE_PATH}`;
	}

	/** Forgets the owner token and publishes the signed-out status. */
	private dropToken(): void {
		this.cancelExpiry?.();
		this.cancelExpiry = null;
		if (!this.token) return;
		this.token = null;
		this.publish();
	}

	/** Publishes the current status unless the session is closed. */
	private publish(): void {
		if (!this.closed) this.host.statusChanged(this.status());
	}

	/** Throws when close or a later approval replaced this generation. */
	private assertCurrent(generation: number): void {
		if (this.closed || generation !== this.generation)
			throw new Error("Owner approval was replaced");
	}

	/** Throws after close. */
	private assertOpen(): void {
		if (this.closed) throw new OwnerSessionUnavailableError();
	}
}
