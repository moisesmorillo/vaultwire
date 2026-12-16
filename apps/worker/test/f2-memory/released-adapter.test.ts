import { env } from "cloudflare:test";
import type { Env } from "@worker/env";
import {
	call,
	issueMemoryToken,
	memoryEnv,
	registerClient,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	ReleasedCapture,
	ReleasedError,
	ReleasedHandshake,
	ReleasedRecall,
	releasedCaptureRequest,
	releasedHandshakeRequest,
	releasedRecallRequests,
} from "@worker/test-fixtures/released-memory-adapter-0.1.0";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

/** Pinned remote of the fixture repository. */
const REMOTE = "git@github.com:org/repo.git";

/** A fresh UUIDv7 operation key. */
function newKey(): string {
	const hex = Date.now().toString(16).padStart(12, "0");
	return `${hex.slice(0, 8)}-${hex.slice(8)}-7abc-8def-${crypto.randomUUID().slice(-12)}`;
}

/** One answer of the Worker: its status, its body and its features. */
interface Answer {
	status: number;
	body: unknown;
	features: string | null;
}

/** Enroll one adapter. Returns a function that sends a memory request with its token. */
async function releasedAdapter(
	bindings: Env,
): Promise<(route: string, body: unknown) => Promise<Answer>> {
	const tokens = await issueMemoryToken(
		bindings,
		await registerClient(bindings),
		{ scope: "memory:recall memory:capture", remote: REMOTE, project: "new" },
	);
	return async (route, body) => {
		const response = await call(bindings, `/memory/v1/${route}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${tokens.access_token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		});
		return {
			status: response.status,
			body: await response.json(),
			features: response.headers.get("Vaultwire-Memory-Features"),
		};
	};
}

/** `value` with an unknown field in each of its objects, as a later Worker can send it. */
function later(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(later);
	if (typeof value !== "object" || value === null) return value;
	return {
		...Object.fromEntries(
			Object.entries(value).map(([name, item]) => [name, later(item)]),
		),
		later_field: { text: "later value" },
	};
}

/**
 * Read `answer` with the released reader, as it is and with an unknown field in each object. Both
 * must give the same value, which this function returns.
 */
function read<T>(answer: Answer, status: number, reader: z.ZodType<T>): T {
	expect(answer.status).toBe(status);
	const value = reader.parse(answer.body);
	expect(reader.parse(later(answer.body))).toEqual(value);
	expect(JSON.stringify(value)).not.toContain("later");
	return value;
}

describe("released memory package 0.1.0", () => {
	it("enrolls, captures, recalls and replaces against this Worker", async () => {
		const send = await releasedAdapter(memoryEnv(env));
		const { epoch } = read(
			await send("handshake", releasedHandshakeRequest(REMOTE)),
			200,
			ReleasedHandshake,
		);
		const first = releasedCaptureRequest({
			epoch,
			key: newKey(),
			learning: "Run the generator first.",
		});
		const created = read(await send("capture", first), 200, ReleasedCapture);
		if (created.result !== "created") throw new Error(created.result);
		expect(
			read(
				await send("capture", { ...first, key: newKey() }),
				200,
				ReleasedCapture,
			).result,
		).toBe("duplicate");

		const requests = releasedRecallRequests(1);
		for (const request of Object.values(requests)) {
			const answer = await send("recall", request);
			expect(answer.features?.split(",")).toContain("work-recall");
			expect(read(answer, 200, ReleasedRecall).snippets).toMatchObject([
				{
					memory_id: created.memory_id,
					conclusion: "Run the generator first.",
				},
			]);
		}
		expect(
			read(await send("recall", requests.automatic), 429, ReleasedError).error,
		).toBe("capped");

		const prior = { memory_id: created.memory_id, etag: created.etag };
		/** Capture that replaces the first fact with `learning`. */
		const replacement = (learning: string) =>
			releasedCaptureRequest({ epoch, key: newKey(), learning, prior });
		expect(
			read(
				await send("capture", replacement("Run the new generator.")),
				200,
				ReleasedCapture,
			),
		).toMatchObject({ result: "replaced", supersedes: created.memory_id });
		expect(
			read(
				await send("capture", replacement("Run another generator.")),
				412,
				ReleasedError,
			).error,
		).toBe("conflict");
		expect(read(await send("capture", first), 200, ReleasedCapture)).toEqual(
			created,
		);
		expect(
			read(
				await send("capture", { ...first, key: newKey() }),
				200,
				ReleasedCapture,
			).result,
		).toBe("retired");
	});

	it("acts on a stale epoch and on an invalid request", async () => {
		const send = await releasedAdapter(memoryEnv(env));
		const stale = releasedCaptureRequest({
			epoch: `a${"0".repeat(31)}`,
			key: newKey(),
			learning: "Run the generator first.",
		});
		expect(read(await send("capture", stale), 409, ReleasedError).error).toBe(
			"epoch_mismatch",
		);
		expect(
			read(await send("recall", { query: "" }), 400, ReleasedError).error,
		).toBe("invalid_request");
	});
});
