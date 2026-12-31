import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Dependabot configuration", () => {
	it("checks both root ecosystems after a seven-day cooldown", () => {
		const config = readFileSync(
			new URL("../../.github/dependabot.yml", import.meta.url),
			"utf8",
		);
		const entries = config.split("\n  - ").slice(1);
		expect(entries.map((entry) => entry.split("\n")[0])).toEqual([
			'package-ecosystem: "bun"',
			'package-ecosystem: "github-actions"',
		]);
		for (const entry of entries) {
			expect(entry).toContain('\n    directory: "/"\n');
			expect(entry).toContain("\n    cooldown:\n      default-days: 7\n");
		}

		const [bun, actions] = entries;
		expect(bun).toContain(
			'    commit-message:\n      prefix: "fix"\n      prefix-development: "chore"\n      include: "scope"',
		);
		expect(actions).toContain('    commit-message:\n      prefix: "chore"\n');
		const groups = bun?.split("\n    groups:\n")[1];
		expect(groups?.match(/^ {6}[^ #\n].*$/gm)).toEqual([
			"      dev-dependencies:",
		]);
		expect(bun).toContain(
			'    groups:\n      dev-dependencies:\n        dependency-type: "development"\n',
		);
	});
});
