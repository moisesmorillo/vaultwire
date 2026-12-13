import { env, runInDurableObject } from "cloudflare:test";
import type { AdmissionRoute, AuthorizationContext } from "@vaultwire/protocol";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { clearTestVault } from "@worker/test-fixtures/admission";
import { TEXT_FIXTURE_EPOCH } from "@worker/test-fixtures/text-files";
import { createWorker } from "@worker/transport/worker";
import { describe, expect, it } from "vitest";

/** Identity of every request in the wiring scenario. */
const IDENTITY: AuthorizationContext = {
	client_id: "route-wiring-client",
	grant_id: "route-wiring-grant",
	scopes: ["vault:read", "vault:write"],
};

/** Record every call of a fake Vault stub as its method name and exact arguments. */
function recordingStub() {
	const calls: Array<{ method: string; args: unknown[] }> = [];
	const stub = new Proxy(
		{},
		{
			/** Return a recorder for any method name. */
			get(_target, property) {
				return async (...args: unknown[]) => {
					calls.push({ method: String(property), args });
					return { ok: true };
				};
			},
		},
	) as unknown as Parameters<typeof bindVaultRoute>[0];
	return { stub, calls };
}

/** Read the stored route of one admission row inside the Vault object. */
async function storedRoute(
	stub: DurableObjectStub,
	id: unknown,
): Promise<string | null | undefined> {
	return runInDurableObject(
		stub,
		(_instance, state) =>
			state.storage.sql
				.exec<{ route: string | null }>(
					"SELECT route FROM operation_admissions WHERE id = ?",
					String(id),
				)
				.toArray()[0]?.route,
	);
}

/** Build one stateless MCP tool call request. */
function mcpCall(name: string, args: object): Request {
	const body = JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
	return new Request("https://route-wiring.invalid/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"content-length": String(new TextEncoder().encode(body).byteLength),
		},
		body,
	});
}

describe("admission route binding", () => {
	it("binds the route into every admission and content-read call", async () => {
		const { stub, calls } = recordingStub();
		const gateway = bindVaultRoute(stub, "mcp");
		const [c, i, d, r, k, t, g] = [
			"c",
			"i",
			"d",
			"r",
			"k",
			"t",
			"g",
		] as never[];
		await gateway.beginMutation(c, d, k);
		await gateway.authorize(c, i, "admission");
		await gateway.authorize(c, i);
		await gateway.commitText(c, i, t, "content", k);
		await gateway.authorizeBlob(c, i, "admission", k);
		await gateway.commitBlob(c, i, t, k);
		await gateway.readBlobMetadata(c, r, "admission", g);
		await gateway.readText(c, r, "admission", g);
		await gateway.beginRenameSource(c, r, k);
		await gateway.authorizeRenameSource(c, i, "admission", k);
		await gateway.commitFileCommand(c, i, t, d, k);
		await gateway.finishAdmission(c, t, "settled");
		await gateway.readVault(c, "admission");
		expect(calls).toEqual([
			{ method: "beginMutation", args: [c, d, "mcp", k] },
			{ method: "authorize", args: [c, i, "mcp", "admission"] },
			{ method: "authorize", args: [c, i, "mcp", undefined] },
			{ method: "commitText", args: [c, i, t, "content", "mcp", k] },
			{ method: "authorizeBlob", args: [c, i, "admission", "mcp", k] },
			{ method: "commitBlob", args: [c, i, t, "mcp", k] },
			{ method: "readBlobMetadata", args: [c, r, "mcp", "admission", g] },
			{ method: "readText", args: [c, r, "mcp", "admission", g] },
			{ method: "beginRenameSource", args: [c, r, "mcp", k] },
			{
				method: "authorizeRenameSource",
				args: [c, i, "admission", "mcp", k],
			},
			{ method: "commitFileCommand", args: [c, i, t, d, "mcp", k] },
			{ method: "finishAdmission", args: [c, t, "settled"] },
			{ method: "readVault", args: [c, "admission"] },
		]);
	});

	it("stores rest for /v1 requests and mcp for /mcp requests", async () => {
		const stub = env.VAULTS.get(env.VAULTS.idFromName("route-wiring.invalid"));
		await runInDurableObject(stub, (_instance, state) => {
			clearTestVault(state.storage);
			state.storage.sql.exec("PRAGMA foreign_keys = ON");
			initializeVaultStorage(
				state.storage,
				() => TEXT_FIXTURE_EPOCH,
				() => Date.now(),
			);
		});
		const observed: Array<{
			method: string;
			route: AdmissionRoute;
			stored: string | null | undefined;
		}> = [];
		/** Read the stored route of the ticket that one publication or read uses, then forward the call. */
		const observing = new Proxy(stub, {
			/** Wrap each stub method. Publication and text reads record the stored ticket route first. */
			get(target, property) {
				const method = Reflect.get(target, property, target);
				if (typeof method !== "function") return method;
				return async (...args: unknown[]) => {
					if (property === "commitText" || property === "readText") {
						const ticket = property === "commitText" ? args[2] : args[3];
						observed.push({
							method: property,
							route: (property === "commitText"
								? args[4]
								: args[2]) as AdmissionRoute,
							stored: await storedRoute(stub, ticket),
						});
					}
					return Reflect.apply(method, target, args);
				};
			},
		});
		const worker = createWorker(
			async () => IDENTITY,
			(_env, _request, route) => bindVaultRoute(observing, route),
			() => new R2BlobStore(env.R2_BUCKET),
		);
		const put = await worker.fetch(
			new Request("https://route-wiring.invalid/v1/files/rest.md", {
				method: "PUT",
				headers: { "if-none-match": "*", "x-vault-epoch": TEXT_FIXTURE_EPOCH },
				body: "rest body",
			}),
			env,
		);
		expect(put.status).toBe(201);
		const get = await worker.fetch(
			new Request("https://route-wiring.invalid/v1/files/rest.md"),
			env,
		);
		expect(get.status).toBe(200);
		await get.text();
		const created = await worker.fetch(
			mcpCall("create_note", {
				path: "mcp.md",
				epoch: TEXT_FIXTURE_EPOCH,
				content: "mcp body",
			}),
			env,
		);
		expect(created.status).toBe(200);
		await created.text();
		const read = await worker.fetch(
			mcpCall("read_note", { path: "mcp.md" }),
			env,
		);
		expect(read.status).toBe(200);
		await read.text();
		expect(observed).toEqual([
			{ method: "commitText", route: "rest", stored: "rest" },
			{ method: "readText", route: "rest", stored: "rest" },
			{ method: "commitText", route: "mcp", stored: "mcp" },
			{ method: "readText", route: "mcp", stored: "mcp" },
		]);
	});
});
