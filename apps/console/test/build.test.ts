// @vitest-environment node
import { readdir, readFile } from "node:fs/promises";
import { runInThisContext } from "node:vm";
import { APP_CSS } from "@console/app.css";
import {
	buildConsole,
	bundleConsole,
	shakeProtocolSource,
} from "@console-tools/build";
import { CONSOLE_CSS, listSelectors, THEMES } from "@vaultwire/ui";
import { describe, expect, it } from "vitest";

/** Read one build output file. */
function output(name: string): Promise<string> {
	return readFile(new URL(`../dist/${name}`, import.meta.url), "utf8");
}

describe("console build", () => {
	it("writes the script and the stylesheet that the Worker embeds, and the same text each time", async () => {
		const written = await buildConsole();
		expect(await output("console.js.txt")).toBe(written.script);
		expect(await output("console.css.txt")).toBe(written.style);
		// The Worker names each file by a digest of its text, so the build must not vary.
		expect(await bundleConsole()).toEqual(written);
	});

	it("puts the design system sheet first, then the application rules", async () => {
		const { style } = await bundleConsole();
		expect(style.startsWith(`${CONSOLE_CSS}\n`)).toBe(true);
		expect(style.endsWith(`\n${APP_CSS}`)).toBe(true);
	});

	it("keeps the stylesheet text and the unused parts of the schema library out of the script", async () => {
		const { script } = await bundleConsole();
		expect(script.includes(".vw-dial{")).toBe(false);
		// The script checks each answer with the protocol schemas, so it holds the schema library.
		// It holds the English error texts only, and no schema of a route that it does not call.
		expect(script.includes("Неверный ввод")).toBe(false);
		expect(script.includes("Entrada inválida")).toBe(false);
		expect(script.includes("idempotency_key")).toBe(false);
		// It holds a constant of the protocol package only when the console reads it. So it has no
		// JSON Schema generator, which only the tool listings of the Worker use, and no schema of
		// the recall route, which is in a file from which the console reads other schemas.
		expect(script.includes("draft-2020-12")).toBe(false);
		expect(script.includes("budget_ms")).toBe(false);
		// The list pattern, the paging and the help texts of OAB-127.1 added about 10,000 characters, and the measurement history schemas about 3,000.
		// The memory list of OAB-127.9 added about 10,000: the row menu, the project search, the import section, the record detail window and their texts in two languages.
		// The corrections of OAB-127.9 and the Activity filters of OAB-127 brought the script to 343,748 characters.
		// The measurement charts of OAB-127.5 added about 30,300 characters of drawing code and texts, and no dependency.
		// The Profile of OAB-127.12 added about 13,500: the preferences store, the time zone formats, the time zone select and their texts in two languages.
		// The storage screen of OAB-127.8 added about 11,600: its texts in two languages, the question before a cleanup, the progress, the storage use and their schemas.
		// The table view of the measurement history of OAB-127.14 added about 13,900 characters: the rows, the pages, the detail window of one hour and their texts in two languages.
		// The script was then 413,001 characters.
		// The run list of the backups, its detail window, its states and its texts in two languages (OAB-127.10) added about 6,100.
		// The tolerant export schemas and the rows for an older service (OAB-127.10) added about 2,500.
		// The script was then 421,634 characters.
		// The Overview of OAB-127.13 added about 2,700: the kinds bar with its legend, the short ids and icons of the devices, the short age, the retry of a section, the input watch for the title focus, and their texts in two languages. The requests chart is the code of the Measurements screen, so it added almost nothing.
		// The script was then 424,320 characters.
		// The plain words of OAB-127.15 added about 16,700: longer sentences that say what the owner does, in two languages, a help text for each of the 15 diagnostics facts, and a text for each limit that stops an import. One key for each repeated text and one function for each kind of number took about 1,000 back.
		// The script was then 441,010 characters.
		// The time zone combobox of OAB-127.16 added about 4,100: the list with its regions, the keyboard of the combobox pattern, the search without accents and with a rank, the place of the list in the visible area of a phone, the revision of the open list in a change, and the count texts in two languages. It replaced the native select, which the browser drew without script.
		// The script was then 444,942 characters.
		// The build of OAB-127.18 took about 66,000 back and changed no source of the console: the schema library by name, which removed about 45,500 of it, and only the constants of the protocol package that the console reads, which removed about 20,600 of schemas.
		// The script is 378,962 characters, and the bound is that size plus about 750.
		//
		// When a change passes the bound, do not raise it first. Build with `CONSOLE_BUILD_META=<file> bun build.ts` and read in that file which module grew.
		// Then remove what the change does not need: an import that keeps a complete module or a complete library, a schema that the console does not parse, a text that the catalog has two times.
		// Raise the bound only for what stays, to the new size plus about 750, and add a line here that says what the new characters hold.
		expect(script.length).toBeLessThan(379_712);
	});

	it("loads nothing from another origin and runs no text as code or markup", async () => {
		const { script, style } = await bundleConsole();
		const hosts = [...`${script}${style}`.matchAll(/https?:\/\/([^/"'`\s)]+)/g)]
			.map((match) => match[1])
			// These are names and not addresses that the page loads: the SVG namespace, and the
			// template of the schema library for the parse of an IPv6 host.
			.filter((host) => host !== "www.w3.org" && !host?.startsWith("[${"));
		expect(hosts).toEqual([]);
		// The policy of the document forbids code from text, so the schema library must not try.
		expect(script).toContain("jitless:!0");
		expect(/@import|url\(/.test(style)).toBe(false);
		expect(/\beval\(|new Function\(|\bimport\(/.test(script)).toBe(false);
	});

	it("makes no code from text while the script loads, so the document policy records no violation", async () => {
		const { script } = await bundleConsole();
		const original = globalThis.Function;
		const made: unknown[][] = [];
		/** Record each use of the Function constructor, which the document policy forbids. */
		const recorder = Object.assign(
			function (this: unknown, ...parts: string[]) {
				made.push(parts);
				return original(...parts);
			},
			{ prototype: original.prototype },
		) as unknown as FunctionConstructor;
		const globals = globalThis as { Function: FunctionConstructor };
		const page = globalThis as { document?: unknown };
		const hadDocument = "document" in page;
		try {
			globals.Function = recorder;
			// The script finds no application root, so it builds its schemas and mounts nothing.
			if (!hadDocument) page.document = { getElementById: () => null };
			runInThisContext(script);
		} finally {
			globals.Function = original;
			if (!hadDocument) delete page.document;
		}
		// The schema library tests if it can compile a parser from text, unless it is told not
		// to before the first schema exists.
		expect(made).toEqual([]);
	});

	it("marks each top-level constant of a protocol file that a call makes, and imports the schema library by name", () => {
		const source = [
			'import { z } from "zod";',
			'import { OtherSchema } from "@protocol/schemas/other";',
			"/** «Límite» of a name. */",
			"const LIMIT = 64;",
			"const NameSchema = z.string().max(LIMIT);",
			"export const PairSchema = z",
			"\t.object({ name: NameSchema, other: OtherSchema })",
			"\t.strict();",
			"export const ToolSchema = z.toJSONSchema(PairSchema);",
			"export const AliasSchema = PairSchema;",
			'export const NAMES = new Set(["a"]);',
			"export let count = read();",
			"export function read(): number {",
			"\tconst inner = z.number().parse(1);",
			"\treturn inner;",
			"}",
			"export const check = (value: unknown) => NameSchema.parse(value);",
			"",
		].join("\n");
		expect(shakeProtocolSource(source)).toBe(
			[
				'import * as z from "zod";',
				'import { OtherSchema } from "@protocol/schemas/other";',
				"/** «Límite» of a name. */",
				"const LIMIT = 64;",
				"const NameSchema = /* @__PURE__ */ (() => z.string().max(LIMIT))();",
				"export const PairSchema = /* @__PURE__ */ (() => z",
				"\t.object({ name: NameSchema, other: OtherSchema })",
				"\t.strict())();",
				"export const ToolSchema = /* @__PURE__ */ (() => z.toJSONSchema(PairSchema))();",
				"export const AliasSchema = PairSchema;",
				'export const NAMES = new Set(["a"]);',
				"export let count = read();",
				"export function read(): number {",
				"\tconst inner = z.number().parse(1);",
				"\treturn inner;",
				"}",
				"export const check = (value: unknown) => NameSchema.parse(value);",
				"",
			].join("\n"),
		);
		// A file without a schema stays as it is.
		const plain = "export const SIZE = 4;\nexport type Size = typeof SIZE;\n";
		expect(shakeProtocolSource(plain)).toBe(plain);
	});

	it("configures the schema library before each schema module", async () => {
		const entry = await readFile(
			new URL("../src/main.tsx", import.meta.url),
			"utf8",
		);
		const imports = [...entry.matchAll(/^import .*$/gm)].map(
			(match) => match[0],
		);
		expect(imports[0]).toBe('import "@console/zod-config";');
	});

	it("never writes markup from text in the application source", async () => {
		const directory = new URL("../src/", import.meta.url);
		const files = (await readdir(directory, { recursive: true })).filter(
			(name) => /\.tsx?$/.test(name),
		);
		expect(files.length).toBeGreaterThan(15);
		const unsafe: string[] = [];
		for (const name of files) {
			const text = await readFile(new URL(name, directory), "utf8");
			if (
				/innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write/.test(
					text,
				)
			)
				unsafe.push(name);
		}
		expect(unsafe).toEqual([]);
	});

	it("makes each date text and each time text in the format module", async () => {
		const directory = new URL("../src/", import.meta.url);
		const files = (await readdir(directory, { recursive: true })).filter(
			(name) => /\.tsx?$/.test(name) && name !== "format.ts",
		);
		const own: string[] = [];
		for (const name of files) {
			const text = await readFile(new URL(name, directory), "utf8");
			// A date made here does not follow the time zone and the formats of the owner.
			if (
				/toISOString\(|toUTCString\(|toLocale(?:Date|Time)?String\(|toDateString\(|toTimeString\(/.test(
					text,
				)
			)
				own.push(name);
		}
		expect(own).toEqual([]);
	});

	it("is a step of each Wrangler configuration, so each Worker bundle has the current files", async () => {
		const directory = new URL("../../worker/", import.meta.url);
		const configs = (await readdir(directory)).filter((name) =>
			/^wrangler.*\.jsonc$/.test(name),
		);
		expect(configs.length).toBeGreaterThanOrEqual(4);
		for (const name of configs) {
			const text = await readFile(new URL(name, directory), "utf8");
			expect(text, name).toContain(
				'"build": { "command": "bun build.ts", "cwd": "../console" }',
			);
		}
	});

	it("names each application class with the design system prefix", () => {
		const foreign = listSelectors(APP_CSS).filter((selector) =>
			[...selector.matchAll(/\.([a-zA-Z_-][\w-]*)/g)].some(
				(match) => !/^(vw-|is-)/.test(match[1] ?? ""),
			),
		);
		expect(foreign).toEqual([]);
	});

	it("keeps the section tabs on one line that scrolls, with a fade at an edge that hides a tab", () => {
		// Five section tabs do not fit a phone. A second line reads as a second group of tabs.
		expect(APP_CSS).not.toContain("flex-wrap:wrap;overflow:visible");
		expect(APP_CSS).toContain(
			".vw-tabs--section{margin-top:30px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}",
		);
		expect(APP_CSS).toContain(".vw-tabs--section .vw-tab{flex:none}");
		expect(APP_CSS).toContain(
			".vw-tabs--section.is-more-end{mask-image:linear-gradient(to left,transparent,black 44px)}",
		);
		expect(APP_CSS).toContain(
			".vw-tabs--section.is-more-start{mask-image:linear-gradient(to right,transparent,black 44px)}",
		);
	});

	it("places the row menu in the window and not in its table, so no table edge cuts it", () => {
		expect(APP_CSS).toContain(".vw-menu{position:fixed;");
	});

	it("gives each device of the bar view the same columns, so a track length is not a value", () => {
		// A column that follows its text gives each row a different track. That reads as progress.
		expect(APP_CSS).toContain(
			"@media (min-width:701px){.vw-devices--bars .vw-device{grid-template-columns:26px minmax(0,180px) minmax(60px,1fr) 270px}",
		);
		expect(APP_CSS).not.toMatch(
			/\.vw-devices--bars \.vw-device\{grid-template-columns:[^}]*(max-content|auto)/,
		);
		// On a phone the name and the facts each get the full row, so no name is cut to two letters.
		expect(APP_CSS).toContain(
			".vw-devices--bars .vw-device{grid-template-columns:20px minmax(0,1fr)}",
		);
		expect(APP_CSS).toContain(
			".vw-devices--bars .vw-device :is(b,small){grid-column:2;grid-row:auto;white-space:normal;overflow:visible;overflow-wrap:anywhere}",
		);
	});

	it("gives each theme preview its two colors from the theme registry", async () => {
		const { style } = await bundleConsole();
		expect(THEMES.length).toBe(6);
		for (const theme of THEMES)
			expect(style, theme.id).toContain(
				`.vw-swatch[data-vw-theme="${theme.id}"]{--vw-swatch-a:${theme.swatch[0]};--vw-swatch-b:${theme.swatch[1]}}`,
			);
		// The application rules hold no color of their own: the registry gives each one.
		expect(APP_CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
	});

	it("stacks a marked table on a phone with a label for each value", () => {
		for (const rule of [
			".vw-table--stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}",
			".vw-table--stack :is(tbody,tr,td,th.vw-cell-head){display:block}",
			".vw-table--stack td[data-label]::before{content:attr(data-label);display:block;",
		])
			expect(APP_CSS).toContain(rule);
		const phone = APP_CSS.slice(
			APP_CSS.lastIndexOf("@media (max-width:700px)"),
		);
		expect(phone).toContain(".vw-table--stack thead{");
	});

	it("gives each control a target of 44 pixels where a finger is the pointer", () => {
		expect(APP_CSS).toContain(
			"@media (pointer:coarse),(max-width:1050px){.vw-header .vw-btn,.vw-content .vw-btn,.vw-dialog .vw-btn,.vw-nav-item{min-height:var(--vw-tap);min-width:var(--vw-tap)}",
		);
	});

	it("marks the first cell of a selected row and shows a status message above an open dialog", () => {
		expect(APP_CSS).toContain(
			".vw-table tr.is-selected th.vw-cell-head{background:var(--vw-wash)}",
		);
		expect(APP_CSS).toContain(".vw-toast--dialog{");
		// A blocked control stays in the focus order, so its text must stay readable.
		expect(APP_CSS).toContain(
			".vw-switch[aria-disabled=true]{cursor:default;opacity:.6}\n.vw-btn[aria-disabled=true]{opacity:.6}",
		);
	});

	it("keeps a line of prose near 80 characters", () => {
		for (const rule of [
			".vw-prose{max-width:58ch}",
			"max-width:60ch",
			"max-width:62ch",
		])
			expect(APP_CSS).toContain(rule);
	});
});
