import {
	type FolderGuideConfig,
	isGuidePath,
	parseFolderGuideConfig,
	requestsGuideToken,
} from "@worker/application/folder-guides";
import { describe, expect, it } from "vitest";

/** Configuration of a deployment whose guide file name is `AGENTS.md`. */
const AGENTS: FolderGuideConfig = parseFolderGuideConfig("AGENTS.md");

describe("folder guide configuration", () => {
	it.each([
		["unset", undefined],
		["empty", ""],
	])("is off when %s", (_case, value) => {
		expect(parseFolderGuideConfig(value)).toEqual({ kind: "off" });
	});

	it("accepts one Markdown segment and keys it by the protocol path rules", () => {
		expect(parseFolderGuideConfig("AGENTS.md")).toEqual({
			kind: "on",
			name: "AGENTS.md",
			nameKey: "agents.md",
		});
	});

	it("normalizes the name to NFC before it keys it", () => {
		expect(parseFolderGuideConfig("Guía.md")).toEqual({
			kind: "on",
			name: "Guía.md",
			nameKey: "guía.md",
		});
	});

	it.each([
		["a nested path", "a/AGENTS.md"],
		["a name without .md", "AGENTS"],
		["another extension", "AGENTS.txt"],
		["a backslash separator", "a\\AGENTS.md"],
		["a leading separator", "/AGENTS.md"],
		["a dot segment", ".."],
		["a control character", "AG\u0001ENTS.md"],
		["whitespace only", "   "],
		["a name over 512 bytes", `${"a".repeat(510)}.md`],
		[
			"the conflict copy format",
			"AGENTS (conflict MacBook Pro 2026-12-13 1405 r12).md",
		],
		[
			"the conflict copy format with an empty device name",
			"AGENTS (conflict  2026-12-13 1405 r3).md",
		],
		[
			"the conflict copy format in another case",
			"agents (CONFLICT phone 2026-01-02 0000 r1).MD",
		],
	])("is invalid for %s", (_case, value) => {
		expect(parseFolderGuideConfig(value)).toEqual({ kind: "invalid" });
	});

	it("accepts a name that only mentions a conflict", () => {
		expect(parseFolderGuideConfig("conflict notes.md").kind).toBe("on");
	});
});

describe("guide paths", () => {
	it.each([
		["AGENTS.md", true],
		["a/b/AGENTS.md", true],
		["a/b/agents.MD", true],
		["a/AGENTS.md/note.md", false],
		["a/MY-AGENTS.md", false],
		["a/AGENTS.md.md", false],
	])("%s is a guide path: %s", (path, expected) => {
		expect(isGuidePath(path, AGENTS)).toBe(expected);
	});

	it("matches a decomposed path segment against an NFC name", () => {
		const config = parseFolderGuideConfig("Guía.md");
		expect(isGuidePath("x/GUÍA.md", config)).toBe(true);
	});

	it.each([
		["off", { kind: "off" } as const],
		["invalid", { kind: "invalid" } as const],
	])("never matches when the feature is %s", (_case, config) => {
		expect(isGuidePath("AGENTS.md", config)).toBe(false);
	});

	it("rejects a path that is not a valid protocol path", () => {
		expect(isGuidePath("a//AGENTS.md", AGENTS)).toBe(false);
	});
});

describe("guide token requests", () => {
	it.each([
		["a full read", {}, true],
		["an offset", { offset: 0 }, false],
		["a length", { length: 10 }, false],
		["both", { offset: 3, length: 10 }, false],
		["a body-only read", { exclude_frontmatter: true }, false],
		["an explicit whole-note read", { exclude_frontmatter: false }, true],
	])("%s requests a token: %s", (_case, selection, expected) => {
		expect(requestsGuideToken(selection)).toBe(expected);
	});
});
