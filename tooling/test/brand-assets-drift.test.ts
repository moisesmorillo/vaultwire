import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Read one repository file as raw bytes, relative to the repository root. */
function repositoryBytes(path: string): Buffer {
	return readFileSync(new URL(`../../${path}`, import.meta.url));
}

/** Remove one trailing line feed so editor newline policy does not count as drift. */
function withoutTrailingNewline(text: string): string {
	return text.replace(/\r?\n$/, "");
}

describe("Worker brand assets", () => {
	it("bundles the same PNG bytes as the documented icon", () => {
		expect(
			repositoryBytes("apps/worker/src/transport/assets/vaultwire-icon.png"),
		).toEqual(repositoryBytes("docs/assets/vaultwire-icon.png"));
	});

	it("serves the same SVG markup as the documented icon", () => {
		const source = repositoryBytes(
			"apps/worker/src/transport/brand-assets.ts",
		).toString("utf8");
		const match = /const ICON_SVG =\s*'([^']*)';/.exec(source);
		expect(match).not.toBeNull();
		expect(withoutTrailingNewline(match?.[1] ?? "")).toBe(
			withoutTrailingNewline(
				repositoryBytes("docs/assets/vaultwire-icon.svg").toString("utf8"),
			),
		);
	});

	it("keeps production Worker source independent of docs/", () => {
		const source = repositoryBytes(
			"apps/worker/src/transport/brand-assets.ts",
		).toString("utf8");
		expect(source).not.toMatch(/from\s+["'][^"']*docs\//);
	});
});
