import failuresText from "@worker/../skills/vaultwire/references/failures.md";
import skillText from "@worker/../skills/vaultwire/SKILL.md";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** Folder name of the skill, which the Agent Skills format requires as the `name` value. */
const SKILL_FOLDER = "vaultwire";

/** Test ceiling for the SKILL.md line count. The design target is about 120 lines. */
const SKILL_LINE_LIMIT = 130;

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
		const referenceFolders = [
			...failuresText.matchAll(/(?<![\w/.-])([A-Z][\w -]*)\/(?=[\w*])/g),
		].map((match) => match[1]);
		for (const folder of referenceFolders)
			expect(ALLOWED_TOP_FOLDERS).toContain(folder);
	});

	it.each([
		["SKILL.md", skillText],
		["references/failures.md", failuresText],
	])(
		"holds no URL, host, home path, or token-like string in %s",
		(_name, text) => {
			expect(text).not.toMatch(/https?:\/\//i);
			expect(text).not.toMatch(/[a-z0-9-]+\.(dev|com|app)\b/i);
			expect(text).not.toContain("/Users/");
			expect(text).not.toContain("~/");
			expect(text).not.toMatch(/[A-Za-z0-9+/_-]{32,}/);
			expect(text).not.toMatch(/[0-9a-f]{16,}/i);
		},
	);

	it("keeps SKILL.md short and points to the failure reference", () => {
		expect(skillText.split("\n").length).toBeLessThanOrEqual(SKILL_LINE_LIMIT);
		expect(skillText).toContain("references/failures.md");
		expect(skillText).not.toContain("## Failures and recovery");
	});

	it("gives the change evidence, search, on-demand, and body-only rules", () => {
		for (const rule of [
			"`changes`",
			"`replayed`",
			"`truncated`",
			"`superseded`",
			"do not read the note again for `truncated` alone",
			"When you see only the text of the result, use its summary",
			"`whole_word: true`",
			'`scope: "body"`',
			"load `read_notes` first",
			"`exclude_frontmatter`",
			"never build an `update_note` from body-only content",
		])
			expect(skillText, rule).toContain(rule);
	});

	it("gives the folder guide rules in the workflow", () => {
		for (const rule of [
			"read each guide in its `chain` in full with one `read_notes` call",
			"`guide_token`",
			"`guide_tokens`",
			"`guide.problems`",
			"the owner must fix the guide",
		])
			expect(skillText, rule).toContain(rule);
	});

	it("keeps the failure codes and recovery tools in the reference", () => {
		for (const name of [
			"precondition_failed",
			"epoch_mismatch",
			"match_not_unique",
			"idempotency_in_progress",
			"`get_history`",
			"`restore_note`",
			"`read_notes`",
			"`list_notes`",
			"`search_notes`",
			"403 forbidden_scope",
			"429",
			"`guide_required`",
			"`missing`",
			"`guide_protected`",
			"`guide_unusable`",
			"`guide_config_invalid`",
			"fewer `regions` than `match_count`",
		])
			expect(failuresText, name).toContain(name);
	});
});
