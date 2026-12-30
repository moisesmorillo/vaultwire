import { listRules, listSelectors, scopeCss } from "@ui/scope";
import { describe, expect, it } from "vitest";

describe("scopeCss", () => {
	it("puts the scope before every selector of a rule list", () => {
		expect(scopeCss(".a{color:red}.b,.c:hover{top:0}", ".root")).toBe(
			".root .a{color:red}.root .b,.root .c:hover{top:0}",
		);
	});

	it("scopes rules inside media, container and supports blocks", () => {
		expect(
			scopeCss(
				"@media (max-width:700px){.a{top:0}}@container (max-width:9px){.b{top:0}}@supports not (x:y){.c{top:0}}",
				".root",
			),
		).toBe(
			"@media (max-width:700px){.root .a{top:0}}@container (max-width:9px){.root .b{top:0}}@supports not (x:y){.root .c{top:0}}",
		);
	});

	it("keeps keyframes and their steps unchanged", () => {
		const css = "@keyframes vw-in{from{opacity:0}to{opacity:1}}.a{top:0}";
		expect(scopeCss(css, ".root")).toBe(
			"@keyframes vw-in{from{opacity:0}to{opacity:1}}.root .a{top:0}",
		);
	});

	it("keeps commas inside functional pseudo-classes in one selector", () => {
		expect(scopeCss(".a:is(.b,.c){top:0}", ".root")).toBe(
			".root .a:is(.b,.c){top:0}",
		);
	});

	it("keeps a comma inside an attribute value in one selector", () => {
		expect(scopeCss('.a[data-x="p,q"],.b{top:0}', ".root")).toBe(
			'.root .a[data-x="p,q"],.root .b{top:0}',
		);
	});

	it("keeps an escaped quote inside an attribute value", () => {
		expect(scopeCss('.a[data-x="say \\"hi"],button{top:0}', ".root")).toBe(
			'.root .a[data-x="say \\"hi"],.root button{top:0}',
		);
		expect(listSelectors('.a[data-x="say \\"hi"],button{top:0}')).toEqual([
			'.a[data-x="say \\"hi"]',
			"button",
		]);
	});

	it("refuses an at-rule that it cannot scope", () => {
		expect(() => scopeCss("@layer base{button{top:0}}", ".root")).toThrow(
			/@layer/,
		);
		expect(() => scopeCss("@starting-style{.a{top:0}}", ".root")).toThrow(
			/@starting-style/,
		);
	});

	it("refuses a comment, which the walk cannot read", () => {
		expect(() => scopeCss("/* a, b */.a{top:0}", ".root")).toThrow(/comment/);
	});

	it("refuses unbalanced braces", () => {
		expect(() => scopeCss(".a{top:0", ".root")).toThrow(/brace/);
		expect(() => scopeCss(".a{top:0}}", ".root")).toThrow(/brace/);
	});
});

describe("listSelectors", () => {
	it("returns style selectors and skips keyframe steps", () => {
		expect(
			listSelectors(
				"@media (min-width:1px){.a,.b{top:0}}@keyframes k{from{top:0}}.c{top:0}",
			),
		).toEqual([".a", ".b", ".c"]);
	});
});

describe("listRules", () => {
	it("returns each selector with its declarations and its conditions", () => {
		expect(
			listRules(
				"@media (min-width:1px){.a,.b{top:0}}@keyframes k{from{top:0}}.c{left:0}",
			),
		).toEqual([
			{
				selector: ".a",
				declarations: "top:0",
				conditions: ["@media (min-width:1px)"],
			},
			{
				selector: ".b",
				declarations: "top:0",
				conditions: ["@media (min-width:1px)"],
			},
			{ selector: ".c", declarations: "left:0", conditions: [] },
		]);
	});
});
