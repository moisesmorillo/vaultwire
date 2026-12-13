import type { MemoryOwnerAction } from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";
import type { OAuthTransportResponse } from "../src/infrastructure/oauth-transport";
import {
	OwnerMemoryClient,
	type OwnerRequest,
} from "../src/memory/owner-client";
import { OwnerSessionUnavailableError } from "../src/memory/owner-session";
import {
	deletionPreviewFixture,
	deletionReceiptFixture,
	ownerIssuesFixture,
	ownerStateFixture,
	promotionPreviewFixture,
} from "./fixtures/owner-memory";

/** One request that the client sent through the owner session. */
interface SentRequest {
	path: string;
	method: string;
	body: unknown;
}

/** Builds a client whose session answers each request from a queue of responses. */
function setup(...responses: Array<OAuthTransportResponse | Error>) {
	const sent: SentRequest[] = [];
	/** Records the request and answers with the next queued response or error. */
	const request: OwnerRequest = async (path, options = {}) => {
		sent.push({
			path,
			method: options.method ?? "GET",
			body: options.body === undefined ? undefined : JSON.parse(options.body),
		});
		const next = responses.shift();
		if (!next) throw new Error("no response queued");
		if (next instanceof Error) throw next;
		return next;
	};
	return { client: new OwnerMemoryClient(request), sent };
}

/** Builds one JSON response with the given status. */
function json(status: number, body: unknown): OAuthTransportResponse {
	return { status, headers: {}, text: JSON.stringify(body) };
}

describe("owner memory client", () => {
	it("reads and parses the owner state", async () => {
		const test = setup(json(200, ownerStateFixture));
		const result = await test.client.readState();
		expect(result).toEqual({ ok: true, value: ownerStateFixture });
		expect(test.sent).toEqual([
			{ path: "/console/v1/memory", method: "GET", body: undefined },
		]);
	});

	it("reads and parses the open memory issues", async () => {
		const test = setup(json(200, ownerIssuesFixture));
		expect(await test.client.readIssues()).toEqual({
			ok: true,
			value: ownerIssuesFixture,
		});
		expect(test.sent).toEqual([
			{ path: "/console/v1/memory/issues", method: "GET", body: undefined },
		]);
	});

	it("fails an issue read from a server without the issue route", async () => {
		const test = setup({ status: 404, headers: {}, text: "Not found" });
		expect(await test.client.readIssues()).toEqual({
			ok: false,
			error: { kind: "failed" },
		});
	});

	it("sends the action with its exact expected revision", async () => {
		const test = setup(json(200, { owner_revision: 8 }));
		const action: MemoryOwnerAction = {
			action: "set_grant_controls",
			grant_id: "grant-1",
			capture_enabled: false,
			recall_enabled: true,
			expected_owner_revision: 7,
		};
		expect(await test.client.act(action)).toEqual({
			ok: true,
			value: { owner_revision: 8 },
		});
		expect(test.sent).toEqual([
			{ path: "/console/v1/memory/actions", method: "POST", body: action },
		]);
	});

	it("does not send an action that fails the protocol schema", async () => {
		const test = setup();
		const result = await test.client.act({
			action: "set_semantic_budget",
			budget: { daily_recalls: 10, monthly_recalls: 5 },
			expected_owner_revision: 1,
		});
		expect(result).toEqual({ ok: false, error: { kind: "invalid_request" } });
		expect(test.sent).toEqual([]);
	});

	it("maps each error status to one closed result", async () => {
		const cases: Array<[OAuthTransportResponse | Error, unknown]> = [
			[
				json(412, {
					error: "stale_revision",
					message: "m",
					owner_revision: 9,
				}),
				{ kind: "stale_revision", owner_revision: 9 },
			],
			[json(404, { error: "not_found", message: "m" }), { kind: "not_found" }],
			[json(409, { error: "in_use", message: "m" }), { kind: "in_use" }],
			[
				json(400, { error: "invalid_request", message: "m" }),
				{ kind: "invalid_request" },
			],
			[
				json(501, { error: "not_implemented", message: "m" }),
				{ kind: "not_implemented" },
			],
			[
				json(404, { error: "memory_disabled", message: "m" }),
				{ kind: "memory_disabled" },
			],
			[
				json(503, { error: "unavailable", message: "m" }),
				{ kind: "unavailable" },
			],
			[json(401, {}), { kind: "unauthorized" }],
			[new OwnerSessionUnavailableError(), { kind: "unauthorized" }],
			[new Error("network"), { kind: "failed" }],
			[json(500, { error: "other" }), { kind: "failed" }],
			[json(200, { unexpected: true }), { kind: "failed" }],
			[{ status: 200, headers: {}, text: "not json" }, { kind: "failed" }],
		];
		for (const [response, error] of cases) {
			const test = setup(response);
			expect(await test.client.readState()).toEqual({ ok: false, error });
		}
	});

	it("previews and confirms a record deletion against protocol fixtures", async () => {
		const test = setup(
			json(200, deletionPreviewFixture),
			json(200, deletionReceiptFixture),
		);
		const selection = {
			by: "project" as const,
			project_id: ownerStateFixture.projects[0]?.project_id ?? "",
		};
		expect(await test.client.previewDeletion({ selection })).toEqual({
			ok: true,
			value: deletionPreviewFixture,
		});
		const request = {
			preview_hash: deletionPreviewFixture.preview_hash,
			epoch: deletionPreviewFixture.epoch,
			items: deletionPreviewFixture.items.map((item) => ({
				memory_id: item.memory_id,
				ledger_rev: item.ledger_rev,
			})),
		};
		expect(await test.client.confirmDeletion(request)).toEqual({
			ok: true,
			value: deletionReceiptFixture,
		});
		expect(test.sent).toEqual([
			{
				path: "/console/v1/memory/records/deletions/preview",
				method: "POST",
				body: { selection },
			},
			{
				path: "/console/v1/memory/records/deletions",
				method: "POST",
				body: request,
			},
		]);
	});

	it("previews and confirms a promotion against protocol fixtures", async () => {
		const result = {
			promoted: promotionPreviewFixture.items.map((item, index) => ({
				source_memory_id: item.source.memory_id,
				general_memory_id: `0190a000-0000-7000-8000-00000000010${index}`,
			})),
		};
		const test = setup(json(200, promotionPreviewFixture), json(200, result));
		const previewRequest = {
			project_id: ownerStateFixture.projects[0]?.project_id ?? "",
			items: promotionPreviewFixture.items.map((item) => item.source),
		};
		expect(await test.client.previewPromotion(previewRequest)).toEqual({
			ok: true,
			value: promotionPreviewFixture,
		});
		expect(
			await test.client.confirmPromotion({
				preview_hash: promotionPreviewFixture.preview_hash,
				epoch: promotionPreviewFixture.epoch,
				items: promotionPreviewFixture.items,
			}),
		).toEqual({ ok: true, value: result });
		expect(test.sent.map((request) => request.path)).toEqual([
			"/console/v1/memory/records/promotions/preview",
			"/console/v1/memory/records/promotions",
		]);
	});

	it("reports the record routes that the server does not implement yet", async () => {
		const test = setup(json(501, { error: "not_implemented", message: "m" }));
		expect(
			await test.client.previewDeletion({
				selection: {
					by: "project",
					project_id: ownerStateFixture.projects[0]?.project_id ?? "",
				},
			}),
		).toEqual({ ok: false, error: { kind: "not_implemented" } });
	});
});
