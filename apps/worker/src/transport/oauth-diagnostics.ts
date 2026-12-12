/** Largest form body the diagnostic reads, in bytes. Real token requests are far smaller. */
const MAX_FORM_BYTES = 8192;
/** Largest number of `resource` values the diagnostic records. */
const MAX_RESOURCE_VALUES = 4;
/** Longest recorded value, in UTF-16 code units. */
const MAX_VALUE_LENGTH = 256;
/** Path of the provider token endpoint (see `tokenEndpoint` in the OAuth options). */
const TOKEN_PATH = "/oauth/token";

/** Cut one untrusted form value to the recorded length. */
function clip(value: string): string {
	return value.slice(0, MAX_VALUE_LENGTH);
}

/**
 * Read a request body as text when it has at most `MAX_FORM_BYTES` bytes.
 * Returns null when the body is absent or larger than the limit. It stops at the first chunk
 * that pushes the total over the limit, so it can hold one chunk past the limit before it
 * cancels the stream.
 */
async function readBoundedText(
	body: ReadableStream<Uint8Array> | null,
): Promise<string | null> {
	if (body === null) return null;
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const item = await reader.read();
			if (item.done) break;
			size += item.value.byteLength;
			if (size > MAX_FORM_BYTES) {
				await reader.cancel();
				return null;
			}
			chunks.push(item.value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}

/**
 * Report whether a response is the provider's `400 invalid_target` JSON error.
 * It rejects when a 400 body is not valid JSON. The caller catches that rejection.
 */
async function isInvalidTarget(response: Response): Promise<boolean> {
	if (response.status !== 400) return false;
	const parsed: unknown = await response.clone().json();
	return (
		typeof parsed === "object" &&
		parsed !== null &&
		(parsed as { error?: unknown }).error === "invalid_target"
	);
}

/** Release an unread body branch so the runtime does not buffer it. Never throws. */
function discard(body: ReadableStream<Uint8Array> | null | undefined): void {
	try {
		void body?.cancel().catch(() => undefined);
	} catch {
		// A locked or closed stream needs no release.
	}
}

/** Report whether the content type is exactly a form body, like the provider does. */
function isFormContentType(value: string | null): boolean {
	return (
		(value ?? "").split(";")[0]?.trim().toLowerCase() ===
		"application/x-www-form-urlencoded"
	);
}

/** Report whether `Content-Length` is a plain number of at most `MAX_FORM_BYTES`. */
function hasSmallLength(value: string | null): boolean {
	if (value === null || !/^\d+$/.test(value)) return false;
	return Number(value) <= MAX_FORM_BYTES;
}

/**
 * Run the provider and log one sanitized `oauth_invalid_target` warning when the token endpoint
 * answers `400 invalid_target`. The warning holds only `grant_type`, `client_id`, and the
 * `resource` values, each cut to 256 characters (at most four values). It never holds
 * codes, refresh tokens, verifiers, client secrets, or headers.
 *
 * Empty `grant_type` and `client_id` values become null.
 *
 * Only a form-encoded `POST` to the token endpoint with a `Content-Length` of at most 8 KiB
 * is observed. Other requests are not cloned. The request is cloned before the provider reads
 * it, and the response is read from a clone, so the client response is unchanged. The unread
 * copy is cancelled on every path, including when the provider throws. Failures inside the
 * diagnostic are swallowed and never alter the response. This helper is temporary diagnostics for Backlog task OAB-79.
 */
export async function observeInvalidTarget(
	request: Request,
	handle: (request: Request) => Promise<Response>,
): Promise<Response> {
	const observed =
		request.method === "POST" &&
		new URL(request.url).pathname === TOKEN_PATH &&
		isFormContentType(request.headers.get("content-type")) &&
		hasSmallLength(request.headers.get("content-length"));
	let copy: ReadableStream<Uint8Array> | null | undefined;
	try {
		copy = observed ? request.clone().body : undefined;
	} catch {
		copy = undefined;
	}
	try {
		const response = await handle(request);
		if (copy === undefined) return response;
		try {
			if (!(await isInvalidTarget(response))) return response;
			const text = await readBoundedText(copy);
			if (text === null) return response;
			const form = new URLSearchParams(text);
			console.warn(
				JSON.stringify({
					event: "oauth_invalid_target",
					grant_type: clip(form.get("grant_type") ?? "") || null,
					client_id: clip(form.get("client_id") ?? "") || null,
					resource: form
						.getAll("resource")
						.slice(0, MAX_RESOURCE_VALUES)
						.map(clip),
				}),
			);
		} catch {
			// Diagnostics must never change the client response.
		}
		return response;
	} finally {
		discard(copy);
	}
}
