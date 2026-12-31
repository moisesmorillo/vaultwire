/**
 * HTTP helpers that every owner route shares: the browser cookie of the CSRF state, the origin
 * checks and the service facts of the deployment.
 * @packageDocumentation
 */
import type { Env } from "@worker/env";
import { isMemoryEnabled } from "@worker/infrastructure/auth/oauth";
import { WORKER_VERSION } from "@worker/transport/owner-pages/version";

/** Raw optional service facts of the deployment. A consumer writes each value as text. */
export interface OwnerServiceMetadata {
	/** Host from SERVICE_ORIGIN, including its port when one is set. */
	serviceHost?: string;
	/** Worker package version that the handler embeds at build time. */
	workerVersion?: string;
	/** Whether the deployment serves agent memory. The console shows its navigation only then. */
	memoryEnabled?: boolean;
}

/** Browser cookie that binds the one-use owner CSRF state to this browser. */
export const OWNER_BROWSER_COOKIE = "__Host-oab-owner";
/** The owner CSRF state expires after ten minutes. */
export const OWNER_STATE_TTL_MS = 10 * 60 * 1000;

/** Read one named cookie without treating unrelated cookie data as trusted input. */
export function readCookie(request: Request, name: string): string | null {
	for (const item of request.headers.get("cookie")?.split(";") ?? []) {
		const [key, ...rest] = item.trim().split("=");
		if (key === name) return rest.join("=");
	}
	return null;
}

/** Return the service facts that the current handler can prove. The values are not escaped. */
export function ownerServiceMetadata(env: Env): OwnerServiceMetadata {
	const metadata: OwnerServiceMetadata = {
		workerVersion: WORKER_VERSION,
		memoryEnabled: isMemoryEnabled(env),
	};
	if (!env.SERVICE_ORIGIN) return metadata;
	try {
		return { ...metadata, serviceHost: new URL(env.SERVICE_ORIGIN).host };
	} catch {
		return metadata;
	}
}

/** Return a text response that cannot be stored by a browser or intermediary. */
export function noStoreText(body: string, status: number): Response {
	return new Response(body, {
		status,
		headers: { "cache-control": "no-store" },
	});
}

/** Check the canonical service origin before any owner measurement read. */
export function isCanonicalOwnerOrigin(request: Request, env: Env): boolean {
	return Boolean(
		env.SERVICE_ORIGIN && new URL(request.url).origin === env.SERVICE_ORIGIN,
	);
}

/** Accept state changes only when both the request URL and Origin match configured service origin. */
export function isSameOrigin(request: Request, env: Env): boolean {
	if (!env.SERVICE_ORIGIN) return false;
	try {
		return (
			new URL(request.url).origin === env.SERVICE_ORIGIN &&
			request.headers.get("origin") === env.SERVICE_ORIGIN
		);
	} catch {
		return false;
	}
}

/** Validate a canonical UUID state identifier. */
export function isUuid(value: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
		value,
	);
}
