import { memoryBursts, vaultTexts } from "@worker-tooling/memory-measure/vault";
import { describe, expect, it } from "vitest";

/** Synthetic origin of the fake Worker. No request leaves the test. */
const ORIGIN = "https://127.0.0.1:1";

/**
 * Fake Worker `fetch`: the manifest lists two Markdown files, the first file reads with `200`,
 * and the second answers `fileStatus`.
 */
function fakeWorker(fileStatus: number) {
	return {
		origin: ORIGIN,
		fetch: (async (input: string | URL | Request) => {
			const url = String(input);
			if (url.startsWith(`${ORIGIN}/v1/manifest`))
				return Response.json({
					entries: [{ path: "a/one.md" }, { path: "a/two.md" }],
					next_page: null,
				});
			if (url.endsWith("/one.md")) return new Response("first file");
			return new Response("failure", { status: fileStatus });
		}) as typeof fetch,
	};
}

describe("vault scan of the measurement harness", () => {
	it("reads every live Markdown file", async () => {
		await expect(vaultTexts(fakeWorker(200), "token")).resolves.toEqual([
			"first file",
			"failure",
		]);
	});

	it("throws when a vault file read does not succeed", async () => {
		await expect(vaultTexts(fakeWorker(500), "token")).rejects.toThrow(
			/vault file read returned 500/,
		);
	});
});

/**
 * Fake memory Worker for the bursts. A holder recall answers `200` after `holdMs`. A host recall
 * answers `429 admission_limited` after `denyMs`, or `200` at once when `admitHost` names its
 * token. Every other request fails the test.
 */
function burstWorker(options: {
	holdMs: number;
	denyMs: number;
	admitHost?: string;
}) {
	/** Wait `ms` milliseconds. */
	const wait = (ms: number) =>
		new Promise((resolve) => setTimeout(resolve, ms));
	return {
		origin: ORIGIN,
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input) !== `${ORIGIN}/memory/v1/recall`)
				throw new Error(`Unexpected request ${String(input)}`);
			const token = new Headers(init?.headers)
				.get("authorization")
				?.replace("Bearer ", "");
			if (token === "holder") {
				await wait(options.holdMs);
				return Response.json({ snippets: [] });
			}
			if (token === options.admitHost) return Response.json({ snippets: [] });
			await wait(options.denyMs);
			return Response.json(
				{ error: "admission_limited", message: "busy" },
				{ status: 429 },
			);
		}) as typeof fetch,
	};
}

/** Burst grants: one holder grant and one grant per host. */
const GRANTS = {
	holder: "holder",
	hosts: [
		{ host: "claude", token: "claude" },
		{ host: "codex", token: "codex" },
		{ host: "pi", token: "pi" },
	],
} as const;

describe("memory bursts of the mixed-load phase", () => {
	it("counts the admission denials per host and no queued denial", async () => {
		const counts = await memoryBursts(
			burstWorker({ holdMs: 200, denyMs: 0 }),
			GRANTS,
			{ rounds: 2, holders: 2, perHost: 2, staggerMs: 20 },
		);
		expect(counts).toEqual({
			memoryCalls: 16,
			memoryDenials: 12,
			queuedDenials: 0,
			hosts: [
				{ host: "claude", calls: 4, denials: 4 },
				{ host: "codex", calls: 4, denials: 4 },
				{ host: "pi", calls: 4, denials: 4 },
			],
		});
	});

	it("counts a denial that returns after an admitted holder as queued", async () => {
		const counts = await memoryBursts(
			burstWorker({ holdMs: 30, denyMs: 150 }),
			GRANTS,
			{ rounds: 1, holders: 2, perHost: 1, staggerMs: 0 },
		);
		expect(counts.memoryDenials).toBe(3);
		expect(counts.queuedDenials).toBe(3);
	});

	it("does not count an admitted host call as a denial", async () => {
		const counts = await memoryBursts(
			burstWorker({ holdMs: 100, denyMs: 0, admitHost: "pi" }),
			GRANTS,
			{ rounds: 1, holders: 2, perHost: 2, staggerMs: 10 },
		);
		expect(counts.hosts).toEqual([
			{ host: "claude", calls: 2, denials: 2 },
			{ host: "codex", calls: 2, denials: 2 },
			{ host: "pi", calls: 2, denials: 0 },
		]);
		expect(counts.memoryDenials).toBe(4);
	});
});
