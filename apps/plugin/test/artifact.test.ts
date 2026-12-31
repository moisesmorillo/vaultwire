import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { renderPluginStylesheet } from "@plugin/ui/stylesheet";
import { buildPlugin } from "@plugin-tools/build";
import { listRules, listSelectors, PLUGIN_SCOPE, THEMES } from "@vaultwire/ui";
import { describe, expect, it } from "vitest";

const outputDirectory = resolve(import.meta.dirname, "../dist");

describe("production plugin artifact", () => {
	it("emits the exact-target open action in the ordinary plugin package", async () => {
		const result = await buildPlugin();
		const bundle = readFileSync(resolve(outputDirectory, "main.js"), "utf8");
		const manifest = JSON.parse(
			readFileSync(resolve(outputDirectory, "manifest.json"), "utf8"),
		);
		const metafile = result.metafile;
		if (!metafile)
			throw new Error("esbuild did not return the requested metafile");
		const builtinNames = new Set(
			builtinModules.map((name) => name.replace(/^node:/, "")),
		);
		/** Detects Node builtin imports and their subpaths in the emitted plugin artifact. */
		const isBuiltin = (specifier: string) =>
			specifier.startsWith("node:") ||
			builtinNames.has(specifier) ||
			[...builtinNames].some((name) => specifier.startsWith(`${name}/`));

		expect(existsSync(resolve(outputDirectory, "main.js"))).toBe(true);
		expect(existsSync(resolve(outputDirectory, "manifest.json"))).toBe(true);
		expect(manifest.id).toBe("vaultwire");
		expect(manifest.name).toBe("Vaultwire");
		expect(manifest.description).toBe(
			"Self-hosted vault sync and storage, with MCP tools for AI agents.",
		);
		expect(manifest.minAppVersion).toBe("1.13.0");
		expect(manifest.isDesktopOnly).toBe(false);
		const sourceManifest = JSON.parse(
			readFileSync(resolve(import.meta.dirname, "../manifest.json"), "utf8"),
		) as { version: string };
		expect(manifest.version).toBe(sourceManifest.version);
		expect(bundle).toMatch(/module\.exports|exports\./);
		expect(bundle).toContain("vaultwire/open");
		expect(bundle).not.toContain("vaultwire/iphone-link-probe");

		const runtimeImports = Object.values(metafile.outputs).flatMap(
			(output) => output.imports,
		);
		expect(
			runtimeImports.filter((item) => item.external).map((item) => item.path),
		).toEqual(["obsidian", "obsidian"]);
		expect(runtimeImports.some((item) => isBuiltin(item.path))).toBe(false);
		expect(
			Object.keys(metafile.inputs).some((input) =>
				/(^|\/)(node:|electron|bun:|node_modules\/(@types\/node|typescript\/))/i.test(
					input,
				),
			),
		).toBe(false);
	});

	it("ships a stylesheet whose every rule is under the plugin scope", async () => {
		await buildPlugin();
		const stylesPath = resolve(outputDirectory, "styles.css");
		expect(existsSync(stylesPath)).toBe(true);
		const styles = readFileSync(stylesPath, "utf8");
		expect(styles).toBe(renderPluginStylesheet());
		const selectors = listSelectors(styles);
		expect(selectors.length).toBeGreaterThan(100);
		const outside = selectors.filter(
			(selector) => !/^\.vaultwire-ui(?=$|[\s.[:>])/.test(selector),
		);
		expect(outside).toEqual([]);
		expect(PLUGIN_SCOPE).toBe(".vaultwire-ui");
		const keyframes = [...styles.matchAll(/@keyframes\s+([\w-]+)/g)].map(
			(match) => match[1],
		);
		expect(keyframes.length).toBeGreaterThan(0);
		expect(keyframes.filter((name) => !name?.startsWith("vw-"))).toEqual([]);
		expect(styles).not.toMatch(/@import|@font-face|url\(|https?:/);
	});

	it("maps the tokens to Obsidian variables by default and keeps each theme selectable", async () => {
		await buildPlugin();
		const styles = readFileSync(resolve(outputDirectory, "styles.css"), "utf8");
		expect(styles).toContain(
			".vaultwire-ui{--vw-bg:var(--background-primary);",
		);
		expect(styles).toContain("--vw-fg:var(--text-normal)");
		for (const theme of THEMES)
			expect(styles, theme.id).toContain(
				`.vaultwire-ui[data-vw-theme="${theme.id}"]{--vw-bg:${theme.colors.bg};`,
			);
		expect(THEMES.map((theme) => theme.id)).toEqual([
			"nox",
			"nova",
			"argus",
			"alba",
			"rose-pine",
			"rose-pine-dawn",
		]);
	});

	it("ships the focus, touch, motion and contrast rules of the tab", () => {
		const styles = readFileSync(resolve(outputDirectory, "styles.css"), "utf8");
		expect(styles).toContain(
			".vaultwire-ui .vw-link:focus-visible{outline:2px solid var(--vw-accent)",
		);
		expect(styles).toContain(".vaultwire-ui .vw-btn:focus-visible");
		expect(styles).toMatch(
			/@media \(any-pointer:coarse\)\{[^@{]*\.vaultwire-ui \.vw-plug \.vw-link[^{]*\{min-height:var\(--vw-tap\)\}/,
		);
		expect(styles).toMatch(/@media \(prefers-reduced-motion:\s*reduce\)/);
		// The plugin buttons take the height of the Obsidian controls (finding F9).
		expect(styles).toContain(
			".vaultwire-ui .vw-plug .vw-btn{min-height:var(--input-height,30px)",
		);
		// Only a selected theme sets Obsidian variables, and only inside the scope.
		const hostVariableRules = styles
			.split("}")
			.filter((rule) => /\{[^{]*(?:^|[;{])--(?!vw-)[a-z-]+:/.test(rule));
		expect(hostVariableRules.length).toBeGreaterThan(0);
		for (const rule of hostVariableRules)
			expect(rule.trim()).toMatch(/^\.vaultwire-ui\[data-vw-theme\]/);
	});

	it("ships the rules of the second review", () => {
		const styles = readFileSync(resolve(outputDirectory, "styles.css"), "utf8");
		// Touch: the 44 px rule has the specificity of the rule that sets the desktop height.
		expect(styles).toMatch(
			/@media \(any-pointer:coarse\)\{\.vaultwire-ui \.vw-plug \.vw-btn,\.vaultwire-ui \.vw-plug \.vw-tab,\.vaultwire-ui \.vw-plug \.vw-link,\.vaultwire-ui \.vw-plug \.vw-hero \.vw-actions \.vw-btn\{min-height:var\(--vw-tap\)\}\}/,
		);
		expect(
			styles.indexOf("@media (any-pointer:coarse){.vaultwire-ui .vw-plug"),
		).toBeGreaterThan(
			styles.indexOf(
				".vaultwire-ui .vw-plug .vw-btn{min-height:var(--input-height",
			),
		);
		// Match Obsidian: the error color gets the same contrast mix as the accent.
		expect(styles).toContain(
			"--vw-danger:color-mix(in srgb,var(--text-error) 70%,var(--text-normal))",
		);
		// Narrow tab: item actions and fact rows stack with one alignment.
		expect(styles).toMatch(
			/@container \(max-width:520px\)\{[^@]*\.vaultwire-ui \.vw-item \.vw-actions\{justify-content:flex-start\}/,
		);
		expect(styles).toMatch(
			/@container \(max-width:520px\)\{[^@]*\.vaultwire-ui \.vw-plug \.vw-facts\{grid-template-columns:minmax\(0,1fr\)/,
		);
		// The text inputs of a wide tab have room for a service URL.
		expect(styles).toContain(
			'@container (min-width:521px){.vaultwire-ui .setting-item-control input[type="text"]{flex:0 0 auto;width:min(24em,45cqi)}}',
		);
		// A theme gives one border token to each secondary control, and keeps a focus ring.
		const edge = "box-shadow:inset 0 0 0 1px var(--vw-edge)";
		for (const control of [
			"button",
			"select",
			'input[type="text"]',
			".vw-btn--outline",
		])
			expect(styles, control).toMatch(
				new RegExp(
					`\\.vaultwire-ui\\[data-vw-theme\\] [^{}]*${control.replace(/[.[\]"=-]/g, "\\$&")}[^{}]*\\{[^}]*${edge.replace(/[()]/g, "\\$&")}`,
				),
			);
		expect(styles).toMatch(
			/\.vaultwire-ui\[data-vw-theme\] \.setting-item-control :is\(button,select,input\):focus-visible\{outline:2px solid var\(--vw-accent\)/,
		);
	});

	it("keeps the button look of Obsidian and of a theme out of each state of a settings tab", () => {
		const styles = readFileSync(resolve(outputDirectory, "styles.css"), "utf8");
		// Obsidian styles a pressed button with `button:not(.clickable-icon).mobile-tap` and a
		// focused one with `button:focus-visible`. A theme styles `:hover` the same way, also
		// below `body.theme-dark` or below the classes of the settings window.
		const tab =
			".vaultwire-ui .vw-plug.vw-plug.vw-plug .vw-tabs[role=tablist] .vw-tab[role=tab]";
		const rules = listRules(styles).filter((rule) =>
			rule.selector.startsWith(tab),
		);
		/** Declarations of the rule with this suffix after the tab selector, outside a condition. */
		const declarationsOf = (suffix: string) =>
			rules.find(
				(rule) =>
					rule.selector === `${tab}${suffix}` && rule.conditions.length === 0,
			)?.declarations ?? "";
		// One rule without a state sets each property of the shape of a cell. Eight classes and
		// attributes are more than a theme selector has, so the rule also holds in each state.
		const shape = declarationsOf("");
		for (const declaration of [
			"background:var(--vw-tab-bg,none)",
			"box-shadow:none",
			"border:0 solid transparent",
			"border-bottom:2px solid var(--vw-tab-line,transparent)",
			"border-radius:var(--vw-radius-sm) var(--vw-radius-sm) 0 0",
			"corner-shape:round",
			"height:auto",
			"min-height:0",
			"padding:12px var(--vw-tab-pad,6px)",
			"margin:0",
			"opacity:1",
			"outline:none",
			"outline-offset:0",
			"transform:none",
			"filter:none",
		])
			expect(shape.split(";"), declaration).toContain(declaration);
		// A theme may change the text of a button, for example to capitals.
		expect(shape).not.toMatch(/text-transform|letter-spacing|font/);
		for (const rule of rules)
			expect(rule.declarations, rule.selector).not.toContain("!important");
		// The states change the cell only through the variables that the shape rule reads.
		expect(declarationsOf("[aria-selected=true]")).toBe(
			"--vw-tab-line:var(--vw-accent)",
		);
		expect(declarationsOf(".mobile-tap")).toBe("--vw-tab-bg:var(--vw-ice)");
		expect(declarationsOf(":focus-visible")).toBe(
			"outline:2px solid var(--vw-accent);outline-offset:-2px",
		);
		// Touch: the strong shape rule keeps the 44 px target.
		const touch = rules.find((rule) =>
			rule.conditions.includes("@media (any-pointer:coarse)"),
		);
		expect(touch?.selector).toBe(tab);
		expect(touch?.declarations).toBe("min-height:var(--vw-tap)");
		expect(styles.indexOf(`{${tab}{min-height:var(--vw-tap)`)).toBeGreaterThan(
			styles.indexOf(`${tab}{background`),
		);
		// The shape rule repeats two values of the design system rule. They must stay equal.
		const design =
			listRules(styles).find(
				(rule) => rule.selector === ".vaultwire-ui .vw-plug .vw-tab",
			)?.declarations ?? "";
		for (const declaration of [
			"background:var(--vw-tab-bg,none)",
			"border-radius:var(--vw-radius-sm) var(--vw-radius-sm) 0 0",
			"padding-inline:var(--vw-tab-pad,6px)",
		])
			expect(design.split(";"), declaration).toContain(declaration);
		// The layout of the row has no width condition in the shipped file.
		expect(styles).toContain(".vaultwire-ui .vw-plug .vw-tabs{gap:0}");
		expect(styles).not.toMatch(
			/@container[^{]*\{[^@]*\.vw-tabs?\{[^}]*(?:flex|gap)/,
		);
	});

	it("ships the quiet version text of the title line", () => {
		const styles = readFileSync(resolve(outputDirectory, "styles.css"), "utf8");
		// The version goes below the title when the line has no room. The title never wraps.
		expect(styles).toMatch(
			/\.vaultwire-ui \.vw-plug-head\{display:flex;flex-wrap:wrap;[^}]*justify-content:space-between/,
		);
		expect(styles).toContain(
			".vaultwire-ui .vw-plug-title{margin:0;white-space:nowrap}",
		);
		// Secondary text in the muted token, and text that the owner can select.
		const version = /\.vaultwire-ui \.vw-version\{([^}]*)\}/.exec(styles)?.[1];
		expect(version).toContain("color:var(--vw-muted)");
		expect(version).toContain("font-size:var(--vw-text-sm)");
		expect(version).toContain("user-select:text");
		expect(version).not.toMatch(/background|border|font-weight/);
		expect(styles).toMatch(
			/\.vaultwire-ui \.vw-version \.vw-sr\{user-select:none/,
		);
	});

	it("keeps the stylesheet text out of the script bundle", async () => {
		await buildPlugin();
		const bundle = readFileSync(resolve(outputDirectory, "main.js"), "utf8");
		expect(bundle).not.toContain(".vw-side{");
		expect(bundle).not.toContain("--vw-light-6");
		expect(bundle).not.toContain("--background-primary");
	});
});
