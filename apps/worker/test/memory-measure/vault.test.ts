import { vaultTexts } from "@worker-tooling/memory-measure/vault";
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
