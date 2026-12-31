import { CHART_CSS } from "@ui/components/chart.css";
import { COMPONENTS_CSS } from "@ui/components/index";
import { PRIMITIVES_CSS } from "@ui/components/primitives.css";
import { contrastRatio } from "@ui/contrast";
import { listRules } from "@ui/scope";
import { THEMES } from "@ui/themes/registry";
import { BASE_TOKENS_CSS, DERIVED_TOKEN_NAMES } from "@ui/tokens.css";
import { describe, expect, it } from "vitest";

/** Declarations of the one rule with this selector. Throws when the sheet has none or many. */
function declarationsOf(selector: string): string {
	const found = listRules(CHART_CSS).filter(
		(rule) => rule.selector === selector && rule.conditions.length === 0,
	);
	if (found.length !== 1)
		throw new Error(`Expected one rule ${selector}, found ${found.length}`);
	return found[0]?.declarations ?? "";
}

describe("chart styles", () => {
	it("is a part of the component sheet", () => {
		expect(COMPONENTS_CSS).toContain(CHART_CSS);
	});

	it("takes each series color from a theme role through a series token", () => {
		expect(BASE_TOKENS_CSS).toContain("--vw-series-1:var(--vw-info)");
		expect(BASE_TOKENS_CSS).toContain("--vw-series-2:var(--vw-highlight)");
		expect(DERIVED_TOKEN_NAMES).toContain("--vw-series-1");
		expect(DERIVED_TOKEN_NAMES).toContain("--vw-series-2");
		expect(declarationsOf(".vw-chart-s1")).toBe("fill:var(--vw-series-1)");
		expect(declarationsOf(".vw-chart-s2")).toBe("fill:var(--vw-series-2)");
		// The band of the slowest answer is the first series, faint, so it never hides the line.
		expect(declarationsOf(".vw-chart-band")).toBe(
			"fill:var(--vw-series-1);fill-opacity:.24",
		);
	});

	it.each(THEMES.map((theme) => [theme.id, theme] as const))(
		"gives each mark of %s a contrast of 3 or more with the page",
		(_id, theme) => {
			// A mark is a graphic, so WCAG 1.4.11 asks for 3. The muted color is for the labels of the axes.
			for (const role of ["info", "highlight", "muted"] as const)
				expect(
					contrastRatio(theme.colors[role], theme.colors.bg),
					role,
				).toBeGreaterThanOrEqual(3);
		},
	);

	it("gives the bar of the second series stripes, because some themes have two series colors that are near", () => {
		// The stripes have the page color, so they show in each theme.
		expect(declarationsOf(".vw-chart-stripe")).toBe(
			"stroke:var(--vw-bg);stroke-width:2",
		);
	});

	it("draws grid lines with the hairline and keeps the axis text in a text color", () => {
		expect(declarationsOf(".vw-chart-grid")).toBe(
			"stroke:var(--vw-hair);stroke-width:1",
		);
		expect(declarationsOf(".vw-chart-axis")).toContain("fill:var(--vw-muted)");
		expect(declarationsOf(".vw-chart-axis")).toContain(
			"font-size:var(--vw-text-xs)",
		);
	});

	it("gives the help button a target of 44 pixels around a small mark", () => {
		expect(declarationsOf(".vw-help")).toContain("width:24px;height:24px");
		// 24 px and 10 px on each side.
		expect(declarationsOf(".vw-help:after")).toBe(
			"content:'';position:absolute;inset:-10px",
		);
	});

	it("puts each help text and each value readout on a solid panel with an edge", () => {
		for (const selector of [".vw-help-tip", ".vw-chart-tip"]) {
			const declarations = declarationsOf(selector);
			expect(declarations, selector).toContain("background:var(--vw-panel)");
			expect(declarations, selector).toContain(
				"border:1px solid var(--vw-edge)",
			);
			expect(declarations, selector).toContain("color:var(--vw-fg)");
		}
	});

	it("gives each row of a bar list the same columns, so a bar length is a value", () => {
		expect(declarationsOf(".vw-bars li")).toContain(
			"grid-template-columns:minmax(0,220px) minmax(60px,1fr) minmax(7ch,auto)",
		);
	});

	it("uses one column for the charts and for a bar row on a phone", () => {
		const phone = listRules(CHART_CSS).filter((rule) =>
			rule.conditions.includes("@media (max-width:700px)"),
		);
		expect(
			phone.find((rule) => rule.selector === ".vw-bar-name")?.declarations,
		).toBe("grid-column:1/-1");
	});

	it("draws the axis text, the grid and the bands in system colors in forced colors", () => {
		const forced = listRules(CHART_CSS).filter((rule) =>
			rule.conditions.includes("@media (forced-colors:active)"),
		);
		/** Declarations of one selector inside the forced colors block. */
		const of = (selector: string) =>
			forced.find((rule) => rule.selector.split(",").includes(selector))
				?.declarations;
		// The muted text token is pale on a forced background. The system text color is not.
		expect(of(".vw-chart-axis")).toBe("fill:CanvasText");
		expect(of(".vw-chart-grid")).toBe("stroke:GrayText");
		expect(of(".vw-chart-band")).toBe("fill:GrayText");
		expect(of(".vw-bar-track")).toBe("fill:GrayText");
	});

	it("gives the value readout no transform: the script keeps it inside the chart", () => {
		expect(CHART_CSS).not.toContain(".vw-chart-tip.is-before");
	});

	it("hides the box around a table for a screen reader without layout width", () => {
		const hidden = listRules(PRIMITIVES_CSS).find(
			(rule) => rule.selector === ".vw-sr",
		)?.declarations;
		expect(hidden).toContain("position:absolute");
		expect(hidden).toContain("width:1px");
		expect(hidden).toContain("overflow:hidden");
	});
});
