import type { MemoryAuthorizationContext } from "@vaultwire/protocol";
import {
	type MemoryVaultGateway,
	memoryFailureReply,
} from "@worker/application/memory";
import type { Env } from "@worker/env";
import { createMemoryWorker } from "@worker/transport/memory";
import { describe, expect, it } from "vitest";

/** Valid recall body. */
const VALID = { query: "tests", session: "session-0001", turn: 1 };

/** Fail a test that reaches an operation it does not use. */
async function unused(): Promise<never> {
	throw new Error("not used");
}

/**
 * Send one recall `body` with a token of `scopes`. `revoked` tells what the Vault knows of the
 * grant. Returns the status, the error code, and the Vault calls in order.
 */
async function recall(
	body: unknown,
	scopes: MemoryAuthorizationContext["scopes"],
	revoked: boolean,
) {
	const calls: string[] = [];
	const gateway: MemoryVaultGateway = {
		memoryHandshake: unused,
		memoryCaptureEnabled: unused,
		memoryCapture: unused,
		memoryImportCount: unused,
		memoryImportStage: unused,
		memoryRecallForMcp: unused,
		memoryGrantRevoked: async () => {
			calls.push("memoryGrantRevoked");
			return revoked;
		},
		memoryRecall: async () => {
			calls.push("memoryRecall");
			return memoryFailureReply(revoked ? "revoked" : "capped");
		},
	};
	const app = createMemoryWorker(
		async () => ({ client_id: "client-r", grant_id: "grant-r", scopes }),
		() => gateway,
	);
	const response = await app.fetch(
		new Request("https://service.test/memory/v1/recall", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
		{} as Env,
	);
	const { error } = (await response.json()) as { error: string };
	return { status: response.status, error, calls };
}

describe("checks of the recall route", () => {
	it("calls the Vault once for a valid request, and the recall refuses a revoked grant", async () => {
		expect(await recall(VALID, ["memory:recall"], false)).toEqual({
			status: 429,
			error: "capped",
			calls: ["memoryRecall"],
		});
		expect(await recall(VALID, ["memory:recall"], true)).toEqual({
			status: 401,
			error: "revoked",
			calls: ["memoryRecall"],
		});
	});

	it.each([
		["a token without the scope", VALID, ["memory:capture"], 403],
		["a malformed body", { ...VALID, extra: 1 }, ["memory:recall"], 400],
	] as const)(
		"answers revoked before the refusal of %s",
		async (_case, body, scopes, status) => {
			expect(await recall(body, [...scopes], true)).toEqual({
				status: 401,
				error: "revoked",
				calls: ["memoryGrantRevoked"],
			});
			expect((await recall(body, [...scopes], false)).status).toBe(status);
		},
	);
});
