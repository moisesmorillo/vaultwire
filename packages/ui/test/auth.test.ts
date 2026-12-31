import { AUTH_CSS } from "@ui/components/auth.css";
import { listRules } from "@ui/scope";
import { describe, expect, it } from "vitest";

/** Declarations of the rule with `selector` outside every at-rule, or undefined. */
function baseRule(selector: string): string | undefined {
	return listRules(AUTH_CSS).find(
		(rule) => rule.selector === selector && rule.conditions.length === 0,
	)?.declarations;
}

/** Declarations of the rule with `selector` inside the narrow-screen media query, or undefined. */
function narrowRule(selector: string): string | undefined {
	return listRules(AUTH_CSS).find(
		(rule) =>
			rule.selector === selector &&
			rule.conditions.includes("@media (max-width:740px)"),
	)?.declarations;
}

describe("consent page parts", () => {
	it("shows the scope identifier at each width", () => {
		// The older `.vw-scope code` rule hides its text on a narrow screen. A consent page
		// must show the exact scope at each width, so the identifier has its own class.
		expect(baseRule(".vw-scope-id")).toContain("margin-left:auto");
		const narrow = narrowRule(".vw-scope>.vw-scope-id") ?? "";
		expect(narrow).toContain("flex-basis:100%");
		expect(narrow).not.toContain("display:none");
		expect(narrowRule(".vw-scope")).toContain("flex-wrap:wrap");
	});

	it("keeps the action buttons in the document order", () => {
		// The focus order and the default submit button follow the document. A rule that
		// moves a button on screen would make the two orders different.
		expect(AUTH_CSS).not.toContain("vw-first");
		expect(AUTH_CSS).not.toMatch(/[;{]order:/);
		expect(AUTH_CSS).not.toContain("row-reverse");
	});

	it("puts a caution of a scope row below the row, clear of the next row", () => {
		expect(baseRule(".vw-scopes .vw-caution")).toBe("margin:0 0 12px");
	});

	it("hides a marked control while it is disabled", () => {
		expect(baseRule('.vw-hide-disabled[aria-disabled="true"]')).toBe(
			"display:none",
		);
	});

	it("removes the frame of a field group and styles its legend as a heading", () => {
		expect(baseRule(".vw-group")).toBe(
			"border:0;padding:0;margin:0;min-width:0",
		);
		expect(baseRule(".vw-group>legend")).toContain("font-weight:700");
	});
});
