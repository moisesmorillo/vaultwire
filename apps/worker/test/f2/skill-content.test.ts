import skillText from "@worker/../skills/vaultwire/SKILL.md";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** Folder name of the skill, which the Agent Skills format requires as the `name` value. */
const SKILL_FOLDER = "vaultwire";

/** Agent Skills rule for a skill name: lowercase words joined by single hyphens. */
const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Top-level folders that the skill may name. Each is a Vaultwire default or a synthetic example,
 * so the public skill never names a folder of a real vault.
 */
const ALLOWED_TOP_FOLDERS = ["Agents", "Projects"];

/**
 * Split the skill text into its YAML frontmatter and its Markdown body.
 * Throws when the text does not start with a closed `---` block, because the format needs one.
 */
function splitSkill(text: string): {
	frontmatter: Record<string, unknown>;
	body: string;
} {
	const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
	if (match === null) throw new Error("SKILL.md has no closed frontmatter");
	const frontmatter: unknown = parse(match[1]);
	if (typeof frontmatter !== "object" || frontmatter === null)
		throw new Error("SKILL.md frontmatter is not a mapping");
	return {
		frontmatter: frontmatter as Record<string, unknown>,
		body: match[2],
	};
}

describe("the vaultwire usage skill", () => {
	it("has Agent Skills frontmatter with a matching name and a bounded description", () => {
		const { frontmatter } = splitSkill(skillText);
		expect(frontmatter.name).toBe(SKILL_FOLDER);
		expect(String(frontmatter.name)).toMatch(SKILL_NAME_PATTERN);
		expect(String(frontmatter.name).length).toBeLessThanOrEqual(64);
		expect(typeof frontmatter.description).toBe("string");
		const description = String(frontmatter.description);
		expect(description.length).toBeGreaterThanOrEqual(1);
		expect(description.length).toBeLessThanOrEqual(1_024);
	});

	it("names every tool that the live server lists", async () => {
		const { token } = await issueToken();
		const listed = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
		});
		const body = (await listed.json()) as {
			result?: { tools?: { name: string }[] };
		};
		const names = body.result?.tools?.map((tool) => tool.name) ?? [];
		expect(names.length).toBeGreaterThan(0);
		const { body: skillBody } = splitSkill(skillText);
		for (const name of names) expect(skillBody, name).toContain(`\`${name}\``);
	});

	it("names only the default and synthetic example folders", () => {
		const folders = [
			...skillText.matchAll(/(?<![\w/.-])([A-Z][\w -]*)\/(?=[\w*])/g),
		].map((match) => match[1]);
		expect(folders.length).toBeGreaterThan(0);
		expect(new Set(folders)).toEqual(new Set(ALLOWED_TOP_FOLDERS));
	});

	it("holds no URL, host, home path, or token-like string", () => {
		expect(skillText).not.toMatch(/https?:\/\//i);
		expect(skillText).not.toMatch(/[a-z0-9-]+\.(dev|com|app)\b/i);
		expect(skillText).not.toContain("/Users/");
		expect(skillText).not.toContain("~/");
		expect(skillText).not.toMatch(/[A-Za-z0-9+/_-]{32,}/);
		expect(skillText).not.toMatch(/[0-9a-f]{16,}/i);
	});
});
