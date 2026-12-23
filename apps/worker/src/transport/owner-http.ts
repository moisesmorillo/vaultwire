/**
 * HTTP helpers that every owner page route shares: the form cookie and body limits, the origin
 * checks and the service facts of the page frame.
 * @packageDocumentation
 */
import type { Env } from "@worker/env";
import { isMemoryEnabled } from "@worker/infrastructure/auth/oauth";
import type { OwnerServiceMetadata } from "@worker/transport/owner-pages/shell";
import { WORKER_VERSION } from "@worker/transport/owner-pages/version";

/** Browser cookie that binds one-use owner form state to this browser. */
export const OWNER_BROWSER_COOKIE = "__Host-oab-owner";
/** Owner form state expires after ten minutes. */
export const OWNER_STATE_TTL_MS = 10 * 60 * 1000;
/** Maximum accepted owner form body. */
const OWNER_FORM_LIMIT = 4_096;

/** Read one named cookie without treating unrelated cookie data as trusted input. */
export function readCookie(request: Request, name: string): string | null {
	for (const item of request.headers.get("cookie")?.split(";") ?? []) {
		const [key, ...rest] = item.trim().split("=");
		if (key === name) return rest.join("=");
	}
	return null;
}

/** Return the escaped service facts that the current handler can prove. */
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

/** Changes of {@link readForm} for a form with one field that a browser can send many times. */
export interface RepeatedFormField {
	/** Name of the field. Its values appear in `repeated`, in form order. */
	name: string;
	/** Optional browser controls paired with each checked value. Reject ambiguous controls with null. */
	pair?: (value: string, form: URLSearchParams) => string | null;
	/** Largest accepted body in bytes. It replaces the limit of an ordinary owner form. */
	limit: number;
}

/**
 * Read one bounded URL-encoded form. Rejects duplicate CSRF or name fields, and any duplicate
 * of a requested extra field. Each requested extra field that is present appears in `fields`.
 * Only the field that `repeated` names can occur more than one time.
 */
export async function readForm(
	request: Request,
	extraFields: readonly string[] = [],
	repeated?: RepeatedFormField,
): Promise<{
	state: string;
	name?: string;
	fields: Partial<Record<string, string>>;
	repeated: string[];
} | null> {
	const limit = repeated?.limit ?? OWNER_FORM_LIMIT;
	if (
		request.headers.get("content-type")?.split(";", 1)[0] !==
		"application/x-www-form-urlencoded"
	)
		return null;
	const declared = request.headers.get("content-length");
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) || Number(declared) > limit)
	)
		return null;
	const reader = request.body?.getReader();
	if (!reader) return null;
	const chunks: Uint8Array[] = [];
	let byteLength = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			byteLength += value.byteLength;
			if (byteLength > limit) {
				await reader.cancel();
				return null;
			}
			chunks.push(value);
		}
		const bytes = new Uint8Array(byteLength);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const form = new URLSearchParams(body);
		const states = form.getAll("csrf");
		const names = form.getAll("name");
		if (states.length !== 1 || names.length > 1) return null;
		const fields: Partial<Record<string, string>> = {};
		for (const field of extraFields) {
			const values = form.getAll(field);
			if (values.length > 1) return null;
			if (values[0] !== undefined) fields[field] = values[0];
		}
		const values: string[] = [];
		if (repeated)
			for (const value of form.getAll(repeated.name)) {
				const paired = repeated.pair ? repeated.pair(value, form) : value;
				if (paired === null) return null;
				values.push(paired);
			}
		return {
			state: states[0] ?? "",
			name: names[0],
			fields,
			repeated: values,
		};
	} catch {
		return null;
	} finally {
		reader.releaseLock();
	}
}

/** Validate a canonical UUID form-state identifier. */
export function isUuid(value: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
		value,
	);
}
