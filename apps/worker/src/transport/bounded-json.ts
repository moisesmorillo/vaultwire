/**
 * Read one small JSON request body with a byte limit. `undefined` for a content type other
 * than `application/json`, a body over `limit` bytes, invalid UTF-8 or invalid JSON. It stops
 * reading at the limit, so a large body never fills memory. It copies each chunk, so it keeps
 * no reference to a large backing buffer.
 *
 * @param request - Request whose body this function consumes.
 * @param limit - Largest accepted body, in bytes.
 */
export async function readBoundedJson(
	request: Request,
	limit: number,
): Promise<unknown> {
	const type = (request.headers.get("content-type") ?? "")
		.split(";", 1)[0]
		?.trim()
		.toLowerCase();
	if (type !== "application/json") return undefined;
	const declared = request.headers.get("content-length");
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) || Number(declared) > limit)
	)
		return undefined;
	const reader = request.body?.getReader();
	if (!reader) return undefined;
	const bytes = new Uint8Array(limit);
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (length + value.byteLength > limit) {
				await reader.cancel();
				return undefined;
			}
			bytes.set(value, length);
			length += value.byteLength;
		}
		return JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(
				bytes.subarray(0, length),
			),
		);
	} catch {
		return undefined;
	} finally {
		reader.releaseLock();
	}
}
