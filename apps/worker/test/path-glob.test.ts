import { compilePathGlob } from "@worker/application/path-glob";
import { describe, expect, it } from "vitest";

/** Return whether one glob matches one full path. */
function matches(glob: string, path: string): boolean {
	return compilePathGlob(glob).matches(path);
}

describe("compilePathGlob", () => {
	it("keeps a single star inside one path segment", () => {
		expect(matches("Projects/*.md", "Projects/plan.md")).toBe(true);
		expect(matches("Projects/*.md", "Projects/a/plan.md")).toBe(false);
		expect(matches("*", "plan.md")).toBe(true);
		expect(matches("*", "a/plan.md")).toBe(false);
	});

	it("lets a double star cross segments and match no folder", () => {
		expect(matches("Projects/**/*.md", "Projects/plan.md")).toBe(true);
		expect(matches("Projects/**/*.md", "Projects/a/b/plan.md")).toBe(true);
		expect(matches("Projects/**", "Projects/a/b/plan.md")).toBe(true);
		expect(matches("**/plan.md", "a/b/plan.md")).toBe(true);
		expect(matches("**/plan.md", "plan.md")).toBe(true);
		expect(matches("Projects/**/*.md", "Other/plan.md")).toBe(false);
	});

	it("lets a double star before a slash end only at a slash", () => {
		expect(matches("a/**/b", "a/b")).toBe(true);
		expect(matches("a/**/b", "a/x/b")).toBe(true);
		expect(matches("a/**/b", "a/x/y/b")).toBe(true);
		expect(matches("a/**/b", "a/xb")).toBe(false);
		expect(matches("**/x.md", "abcx.md")).toBe(false);
		expect(matches("Tasks/**/OAB-*.md", "Tasks/fooOAB-1.md")).toBe(false);
		expect(matches("Tasks/**/OAB-*.md", "Tasks/2026/OAB-1.md")).toBe(true);
	});

	it("matches one non-slash character for a question mark", () => {
		expect(matches("Log/2026-1?-0?.md", "Log/2026-12-05.md")).toBe(true);
		expect(matches("a?b", "a/b")).toBe(false);
		expect(matches("?", "🙂")).toBe(true);
	});

	it("treats every other character literally and case-sensitively over the full path", () => {
		expect(matches("Notes/[x](y).md", "Notes/[x](y).md")).toBe(true);
		expect(matches("Notes/a.md", "Notes/aXmd")).toBe(false);
		expect(matches("notes/*.md", "Notes/a.md")).toBe(false);
		expect(matches("Notes/a", "Notes/a.md")).toBe(false);
		expect(matches("a+b^$|{1}\\d", "a+b^$|{1}\\d")).toBe(true);
	});

	it("matches a pathological glob on a long path in linear time", () => {
		const glob = `${"*a".repeat(15)}*b`;
		const path = "a".repeat(20_000);
		const started = performance.now();
		expect(matches(glob, path)).toBe(false);
		expect(matches(`${"**a".repeat(15)}**b`, `${path}/x`)).toBe(false);
		expect(performance.now() - started).toBeLessThan(500);
	});
});
