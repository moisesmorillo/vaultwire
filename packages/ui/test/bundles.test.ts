import {
	CONSOLE_CSS,
	PAGES_CSS,
	PLUGIN_SCOPE,
	renderPluginCss,
} from "@ui/bundles";
import { WEB_BASE_CSS } from "@ui/components/base.css";
import { COMPONENTS_CSS } from "@ui/components/index";
import { listRules, listSelectors } from "@ui/scope";
import { DEFAULT_DARK_THEME_ID, findTheme, THEMES } from "@ui/themes/registry";
import {
	BASE_TOKENS_CSS,
	DERIVED_TOKEN_NAMES,
	INPUT_TOKEN_NAMES,
} from "@ui/tokens.css";
import { describe, expect, it } from "vitest";

/** Every custom property that a stylesheet reads through `var()`. */
function usedTokens(css: string): Set<string> {
	return new Set(
		[...css.matchAll(/var\((--vw-[a-z0-9-]+)/g)].map((match) => match[1] ?? ""),
	);
}

/** Every custom property that a stylesheet declares. */
function declaredTokens(css: string): Set<string> {
	return new Set(
		[...css.matchAll(/(--vw-[a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? ""),
	);
}

describe("component CSS", () => {
	it("reads only tokens that the token sheet or a component declares", () => {
		const declared = declaredTokens(CONSOLE_CSS);
		const inputs = new Set<string>(INPUT_TOKEN_NAMES);
		for (const token of usedTokens(COMPONENTS_CSS))
			expect(declared.has(token) || inputs.has(token), token).toBe(true);
		for (const token of inputs)
			expect(declared.has(token), `${token} is an input`).toBe(false);
	});

	it("breaks a table cell between words, and only an identifier at any character", () => {
		// `anywhere` lets the table make a column narrower than a word: "Download" became two lines.
		expect(COMPONENTS_CSS).toContain(
			".vw-table td{padding:13px 12px;border-top:1px solid var(--vw-hair);vertical-align:middle;overflow-wrap:break-word}",
		);
		expect(COMPONENTS_CSS).toContain(
			".vw-table :is(code,.vw-wrap,.vw-cell-main small){overflow-wrap:anywhere}",
		);
		expect(COMPONENTS_CSS).toContain(".vw-table .vw-btn{white-space:nowrap}");
	});

	it("holds no color literal, so a theme controls every color", () => {
		expect(COMPONENTS_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(COMPONENTS_CSS).not.toMatch(/\brgba?\(/);
	});

	it("uses only vw-prefixed classes, state classes and keyframes", () => {
		const classes = new Set(
			listSelectors(COMPONENTS_CSS).flatMap((selector) =>
				[...selector.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(
					(match) => match[1] ?? "",
				),
			),
		);
		for (const name of classes)
			expect(name, name).toMatch(/^(?:vw-[a-z0-9-]+|is-[a-z-]+)$/);
		for (const match of COMPONENTS_CSS.matchAll(/@keyframes\s+([\w-]+)/g))
			expect(match[1]).toMatch(/^vw-/);
	});

	it("stops every animation and transition for reduced motion", () => {
		const rules = listRules(COMPONENTS_CSS);
		const stopped = rules
			.filter((rule) =>
				rule.conditions.includes("@media (prefers-reduced-motion: reduce)"),
			)
			.filter(
				(rule) =>
					rule.declarations ===
					"animation:none!important;transition:none!important",
			)
			.map((rule) => rule.selector);
		// Each class of this package starts with vw-, so these selectors match each animated part.
		expect(stopped).toEqual([
			'[class*="vw-"]',
			'[class*="vw-"]:before',
			'[class*="vw-"]:after',
		]);
		const moving = rules.filter((rule) =>
			/(?:^|;)(?:animation|transition):/.test(rule.declarations),
		);
		expect(moving.length).toBeGreaterThan(5);
		for (const rule of moving)
			expect(rule.selector, rule.selector).toMatch(
				/\.vw-[a-z0-9-]+[^ >+~]*(?::{1,2}(?:before|after))?$|^\[class\*="vw-"\]/,
			);
	});

	it("gives each blurred surface a solid background without backdrop-filter", () => {
		const rules = listRules(COMPONENTS_CSS);
		/** The class that a selector ends with, without state or pseudo parts. */
		const subject = (selector: string) =>
			/\.vw-[a-z0-9-]+/.exec(selector.split(" ").at(-1) ?? "")?.[0];
		const fallback = new Set(
			rules
				.filter((rule) =>
					rule.conditions.some((condition) =>
						condition.startsWith("@supports not ((backdrop-filter"),
					),
				)
				.filter((rule) => rule.declarations.includes("background:"))
				.map((rule) => rule.selector),
		);
		const blurred = rules.filter(
			(rule) =>
				rule.declarations.includes("backdrop-filter:blur(var(--vw-blur))") &&
				!rule.conditions.some((condition) => condition.startsWith("@supports")),
		);
		expect(blurred.length).toBeGreaterThan(1);
		for (const rule of blurred)
			expect(fallback.has(subject(rule.selector) ?? ""), rule.selector).toBe(
				true,
			);
	});

	it("gives each interactive class a visible focus ring", () => {
		const ringed = new Set(
			listRules(COMPONENTS_CSS)
				.filter((rule) =>
					/outline:2px solid var\(--vw-accent\)/.test(rule.declarations),
				)
				.map((rule) => rule.selector),
		);
		for (const name of [
			"vw-btn",
			"vw-input",
			"vw-select",
			"vw-switch",
			"vw-check",
			"vw-tab",
			"vw-focusable",
		])
			expect(ringed.has(`.${name}:focus-visible`), name).toBe(true);
		// A cursor-pointer control that is not in the list above would have no ring.
		const clickable = listRules(COMPONENTS_CSS)
			.filter((rule) => rule.declarations.includes("cursor:pointer"))
			.map((rule) => rule.selector);
		// A consent row is a label. Its checkbox takes the focus and has the ring.
		for (const selector of clickable.filter((name) => name !== ".vw-scope"))
			expect(selector, selector).toMatch(
				/\.vw-(?:btn|input|select|switch|check|tab|focusable)\b/,
			);
		// No rule removes the outline.
		expect(COMPONENTS_CSS).not.toMatch(
			/outline(?:-color|-style|-width)?:(?:none|0|transparent)\b/,
		);
	});

	it("lets a state class win over the text defaults of a container", () => {
		// A paragraph can carry vw-notice or vw-success. A container rule that colors the bare
		// paragraph must weigh less than one class, so its class part is inside :where().
		const textDefaults = listRules(COMPONENTS_CSS)
			.filter((rule) => /(?:^|[ >])p$/.test(rule.selector))
			.filter((rule) => /(?:^|;)color:/.test(rule.declarations))
			.map((rule) => rule.selector);
		expect(textDefaults.length).toBeGreaterThan(1);
		for (const selector of textDefaults)
			expect(selector.replace(/:where\([^)]*\)/g, ""), selector).not.toMatch(
				/[.[:]/,
			);
	});

	it("keeps full opacity in each interaction state, so text contrast holds", () => {
		const dimmed = listRules(COMPONENTS_CSS).filter(
			(rule) =>
				/:(?:hover|active|focus)/.test(rule.selector) &&
				/(?:^|;)opacity:/.test(rule.declarations),
		);
		expect(dimmed.map((rule) => rule.selector)).toEqual([]);
	});

	it("declares each derived token in the token sheet", () => {
		for (const name of DERIVED_TOKEN_NAMES)
			expect(BASE_TOKENS_CSS).toContain(`${name}:`);
	});
});

describe("bundles", () => {
	it("gives the console and the static pages every theme", () => {
		for (const theme of THEMES)
			for (const css of [CONSOLE_CSS, PAGES_CSS])
				expect(css).toContain(`[data-vw-theme="${theme.id}"]{`);
	});

	it("keeps element resets out of the plugin bundle", () => {
		const prefix = `${PLUGIN_SCOPE} `;
		for (const selector of listSelectors(renderPluginCss())) {
			if (!selector.startsWith(prefix)) continue;
			// A rule below the scope starts at a part of this package, never at a bare element.
			expect(selector.slice(prefix.length), selector).toMatch(
				/^(?:\.(?:vw|is)-|:where\(\.vw-|\[class\*="vw-"\])/,
			);
			expect(selector, selector).toContain("vw-");
		}
	});

	it("keeps the web page resets out of the plugin bundle", () => {
		expect(CONSOLE_CSS).toContain(WEB_BASE_CSS);
		expect(PAGES_CSS).toContain(WEB_BASE_CSS);
		const selectors = new Set(listSelectors(renderPluginCss()));
		for (const selector of listSelectors(WEB_BASE_CSS))
			expect(selectors.has(`${PLUGIN_SCOPE} ${selector}`), selector).toBe(
				false,
			);
	});

	it("puts every plugin rule under the plugin scope", () => {
		const selectors = listSelectors(renderPluginCss());
		expect(selectors.length).toBeGreaterThan(50);
		for (const selector of selectors)
			expect(
				selector === PLUGIN_SCOPE ||
					selector.startsWith(`${PLUGIN_SCOPE} `) ||
					selector.startsWith(`${PLUGIN_SCOPE}[`) ||
					selector.startsWith(`${PLUGIN_SCOPE}:`),
				selector,
			).toBe(true);
	});

	it("gives the plugin the dark default theme, whatever the menu order", () => {
		const dark = findTheme(DEFAULT_DARK_THEME_ID);
		expect(
			renderPluginCss().startsWith(
				`${PLUGIN_SCOPE}{--vw-bg:${dark?.colors.bg}`,
			),
		).toBe(true);
	});

	it("refuses host tokens that could close the scope rule", () => {
		expect(renderPluginCss("--vw-bg:var(--background-primary)")).toContain(
			`${PLUGIN_SCOPE}{--vw-bg:var(--background-primary)}`,
		);
		for (const bad of [
			"--vw-bg:red}button{color:red",
			"--vw-bg:red;/* x */",
			"color:red",
			"--vw-bg:red;@import url(x)",
		])
			expect(() => renderPluginCss(bad), bad).toThrow(/host token/i);
	});

	it("gives each tab of the settings view an equal part of the width at each width", () => {
		// With the label width only, the tabs sit together at the left of a wide pane, and the
		// background of a hovered or pressed tab stops at the text.
		const rules = listRules(COMPONENTS_CSS);
		/** Joined declarations of the rules with this selector outside each condition. */
		const base = (selector: string) =>
			rules
				.filter((rule) => rule.selector === selector)
				.filter((rule) => rule.conditions.length === 0)
				.map((rule) => rule.declarations)
				.join(";");
		expect(base(".vw-plug .vw-tabs")).toContain("gap:0");
		const tab = base(".vw-plug .vw-tab");
		expect(tab).toContain("flex:1 1 0");
		// With the label as the least width, a long label made its cell wider than the others.
		expect(tab).toContain("min-width:0");
		expect(tab).toContain("text-align:center");
		// A label that does not fit goes to two lines inside its cell. It is never cut, and it
		// never makes the row scroll.
		expect(tab).toContain("white-space:normal");
		expect(tab).toContain("overflow-wrap:anywhere");
		// The break is at a syllable where the page tells the language of the label.
		expect(tab).toContain("hyphens:auto");
		// The height of a line stays the height of the surface, so the row keeps its height.
		expect(tab).not.toContain("line-height");
		expect(tab).toContain("padding-inline:var(--vw-tab-pad,6px)");
		// One rule: no width condition changes the layout of the row. A narrow container only
		// makes the label smaller and the inline padding of a cell less.
		const conditional = rules
			.filter((rule) => rule.conditions.length > 0)
			.filter((rule) => /\.vw-tabs?(?::[a-z-]+)?$/.test(rule.selector))
			.filter((rule) => !rule.selector.includes("vw-tabs--"));
		for (const rule of conditional)
			expect(rule.declarations, rule.selector).toMatch(
				/^(?:font-size:(?:var\(--vw-text-(?:sm|xs)\)|11px)|--vw-tab-pad:(?:2px|0)|--vw-tab-bg:var\(--vw-wash\);color:var\(--vw-fg\))$/,
			);
		expect(
			conditional.some((rule) => rule.declarations === "--vw-tab-pad:2px"),
		).toBe(true);
		// The smallest label size is for a row that has no room for a short label at 12 px.
		expect(
			conditional.find((rule) => rule.declarations === "font-size:11px")
				?.conditions,
		).toEqual(["@container (max-width:240px)"]);
		expect(
			conditional.find((rule) => rule.declarations === "--vw-tab-pad:0")
				?.conditions,
		).toEqual(["@container (max-width:240px)"]);
	});

	it("gives each state of a settings tab one shape for the whole cell", () => {
		const rules = listRules(COMPONENTS_CSS);
		/** Declarations of one selector, with the conditions around its rule. */
		const find = (selector: string) =>
			rules.find((rule) => rule.selector === selector);
		// The top corners take a radius token. The bottom stays square on the selected line.
		expect(find(".vw-plug .vw-tab")?.declarations).toContain(
			"border-radius:var(--vw-radius-sm) var(--vw-radius-sm) 0 0",
		);
		// A touch screen keeps the hover state after a tap, so only a real pointer gets it.
		const hover = find(".vw-plug .vw-tab:hover");
		expect(hover?.conditions).toEqual(["@media (hover:hover)"]);
		// A state sets the variable that the cell reads, so the host of the surface can give the
		// cell one strong background rule for each state.
		expect(find(".vw-plug .vw-tab")?.declarations).toContain(
			"background:var(--vw-tab-bg,none)",
		);
		expect(hover?.declarations).toBe(
			"--vw-tab-bg:var(--vw-wash);color:var(--vw-fg)",
		);
		const pressed = find(".vw-plug .vw-tab:active");
		expect(pressed?.conditions).toEqual([]);
		expect(pressed?.declarations).toContain("--vw-tab-bg:var(--vw-ice)");
		// No state changes the box of the cell, so a tab never moves against the others.
		for (const rule of rules.filter((item) =>
			/^\.vw-plug \.vw-tab:/.test(item.selector),
		))
			expect(rule.declarations, rule.selector).not.toMatch(
				/(?:^|;)(?:padding|margin|height|min-height|border(?:-width|-bottom)?|border-radius|flex)[:-]/,
			);
	});

	it("lets the plugin select each theme on its own root", () => {
		const css = renderPluginCss();
		for (const theme of THEMES)
			expect(css).toContain(`${PLUGIN_SCOPE}[data-vw-theme="${theme.id}"]{`);
	});
});

/** Layers of a `box-shadow` value: the parts between commas that are outside parentheses. */
function shadowLayers(value: string): string[] {
	return value.split(/,(?![^(]*\))/).map((layer) => layer.trim());
}

describe("restraint rules from the design review", () => {
	/** All rules of the web sheets. */
	const rules = listRules(`${WEB_BASE_CSS}${COMPONENTS_CSS}`);

	it("has no blurred color glow without an offset", () => {
		const glows = rules.flatMap((rule) =>
			[...rule.declarations.matchAll(/box-shadow:([^;]+)/g)]
				.flatMap((match) => shadowLayers(match[1] ?? ""))
				.filter((layer) =>
					/^(?:inset )?0 0 [1-9]\d*px var\(--vw-(?!dark-|light-)/.test(layer),
				)
				.map((layer) => `${rule.selector}: ${layer}`),
		);
		expect(glows).toEqual([]);
	});

	it("has a plain page background", () => {
		const body = rules.find((rule) => rule.selector === "body");
		expect(body?.declarations).toContain("background:var(--vw-bg)");
		expect(body?.declarations).not.toContain("gradient");
	});

	it("has no halo that fades a theme color to transparent", () => {
		const halos = rules
			.filter((rule) =>
				/radial-gradient\([^()]*var\(--vw-(?!dark-|light-)[a-z-]+\),transparent/.test(
					rule.declarations,
				),
			)
			.map((rule) => rule.selector);
		expect(halos).toEqual([]);
	});

	it("draws the border of each form control with the edge token", () => {
		for (const selector of [".vw-input", ".vw-select", ".vw-switch"]) {
			const edged = rules.some(
				(item) =>
					item.selector === selector &&
					item.declarations.includes("var(--vw-edge)"),
			);
			expect(edged, selector).toBe(true);
		}
	});

	it("has no divider on one side of a device", () => {
		expect(
			rules.filter((rule) => rule.selector.includes(".vw-device+.vw-device")),
		).toEqual([]);
	});
});
