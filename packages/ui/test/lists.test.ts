import { CONSOLE_CSS } from "@ui/bundles";
import { COMPONENTS_CSS } from "@ui/components/index";
import { LISTS_CSS } from "@ui/components/lists.css";
import { clientForm, clientIcon, ICON_PATHS } from "@ui/icons";
import { listRules, type StyleRule } from "@ui/scope";
import { BASE_TOKENS_CSS } from "@ui/tokens.css";
import { describe, expect, it } from "vitest";

/** Rules of the list parts. */
const rules = listRules(LISTS_CSS);

/** Media condition of the phone layout. */
const PHONE = "@media (max-width:700px)";

/** Give the declarations of each rule with this selector, joined, for one condition or none. */
function declarationsOf(selector: string, condition?: string): string {
	return rules
		.filter((rule) => rule.selector === selector)
		.filter((rule) =>
			condition
				? rule.conditions.includes(condition)
				: rule.conditions.length === 0,
		)
		.map((rule) => rule.declarations)
		.join(";");
}

/** Media condition of a window above the phone layout. */
const WIDE = "@media (min-width:701px)";

/** Media condition of a device whose pointer can hover. */
const HOVER = "@media (hover:hover)";

/** Tell if a rule is a part of the phone layout. */
function onPhone(rule: StyleRule): boolean {
	return rule.conditions.includes(PHONE);
}

describe("list parts in the component sheet", () => {
	it("shows the note of a metric group as a caption of the cards, at each width", () => {
		const caption = declarationsOf(".vw-metric-caption");
		expect(caption).toContain("margin:8px 0 0");
		expect(caption).toContain("color:var(--vw-muted)");
		// No width hides the caption, and no rule puts a note between the cards and the table.
		expect(declarationsOf(".vw-metric-caption", PHONE)).toBe("");
		expect(LISTS_CSS).not.toContain(".vw-metrics+.vw-note");
	});

	it("is a part of each bundle, before the fallback rules", () => {
		expect(COMPONENTS_CSS).toContain(LISTS_CSS);
		expect(COMPONENTS_CSS.indexOf(LISTS_CSS)).toBeLessThan(
			COMPONENTS_CSS.indexOf("@supports not ((backdrop-filter"),
		);
		expect(CONSOLE_CSS).toContain(LISTS_CSS);
	});

	it("declares the one inline padding that the table cells and the paging control share", () => {
		expect(BASE_TOKENS_CSS).toContain("--vw-cell-x:12px");
		// The table cells of the system have this padding as a literal, which a test pins.
		expect(COMPONENTS_CSS).toContain(".vw-table td{padding:13px 12px;");
	});
});

describe("row table", () => {
	it("marks a row that opens a detail with the pointer, a fill and the focus ring of the system", () => {
		// The row has `vw-focusable`, which gives the pointer and the ring in the data rules.
		expect(COMPONENTS_CSS).toContain(
			".vw-table tbody tr.vw-focusable{cursor:pointer}",
		);
		expect(
			declarationsOf(
				".vw-table--rows tbody tr.vw-focusable:hover .vw-cell-head",
			),
		).toContain("background:var(--vw-wash)");
		expect(
			declarationsOf(".vw-table--rows tr.is-selected .vw-cell-head"),
		).toContain("background:var(--vw-wash)");
	});

	it("keeps a control in a row on one line, and breaks only an identifier at any character", () => {
		const anywhere = rules
			.filter((rule) => rule.declarations.includes("overflow-wrap:anywhere"))
			.map((rule) => rule.selector);
		expect(anywhere).toEqual([".vw-table--rows .vw-fact--id"]);
		expect(declarationsOf(".vw-table--rows .vw-cell-end")).toContain(
			"white-space:nowrap",
		);
	});

	it("hides the phone text and the spoken cell labels on a wide window", () => {
		expect(declarationsOf(".vw-cell-label")).toBe("display:none");
		expect(declarationsOf(".vw-only-phone")).toBe("display:none");
	});

	it("draws each row as a card of two lines on a phone, with no column removed", () => {
		// The head stays for assistive technology.
		expect(declarationsOf(".vw-table--rows thead", PHONE)).toContain(
			"clip-path:inset(50%)",
		);
		const row = declarationsOf(".vw-table--rows tbody tr", PHONE);
		expect(row).toContain("display:flex");
		expect(row).toContain("flex-wrap:wrap");
		// Line 1: the name fills the line, and the state is at its end.
		expect(declarationsOf(".vw-table--rows .vw-cell-head", PHONE)).toContain(
			"order:0;flex:1 1 0",
		);
		expect(declarationsOf(".vw-table--rows .vw-cell-end", PHONE)).toContain(
			"order:1;flex:none",
		);
		// An empty part of the full width ends line 1.
		expect(declarationsOf(".vw-table--rows tbody tr:before", PHONE)).toContain(
			"order:2;flex:0 0 100%",
		);
		// Line 2: the facts in small text, each on one line, with a dot between two of them.
		const fact = declarationsOf(".vw-table--rows .vw-fact", PHONE);
		expect(fact).toContain("order:4");
		expect(fact).toContain("font-size:var(--vw-text-sm)");
		expect(fact).toContain("white-space:nowrap");
		expect(
			declarationsOf(".vw-table--rows .vw-fact~.vw-fact:before", PHONE),
		).toContain("content:'·'");
		// Line 2 starts below the name, after the icon. A table without icons starts it at the edge.
		expect(declarationsOf(".vw-table--rows tbody tr:after", PHONE)).toContain(
			"order:3;flex:0 0 28px",
		);
		expect(
			declarationsOf(".vw-table--rows.vw-table--plain tbody tr:after", PHONE),
		).toContain("flex-basis:0");
		// A row action fills the two lines and does not make the card higher.
		expect(
			declarationsOf(".vw-table--rows .vw-cell-end--action", PHONE),
		).toContain("margin:-3px 0 -25px 10px");
		// No rule of the phone layout removes a cell.
		const hidden = rules
			.filter(onPhone)
			.filter((rule) => rule.declarations.includes("display:none"))
			.map((rule) => rule.selector);
		expect(hidden).toEqual([".vw-only-desk"]);
	});

	it("shows no label before a cell on a phone, and keeps each label for assistive technology", () => {
		expect(LISTS_CSS).not.toContain("attr(data-label)");
		// On a wide window the head names each column, so the label is absent.
		expect(declarationsOf(".vw-cell-label")).toBe("display:none");
		// The phone rule comes later and puts the label back in the accessibility tree. It
		// hides the label from the eye only.
		const label = declarationsOf(".vw-cell-label", PHONE);
		expect(label).toContain("display:block");
		expect(label).toContain("position:absolute");
		expect(label).toContain("clip-path:inset(50%)");
		const places = rules
			.map((rule, index) => ({ rule, index }))
			.filter(({ rule }) => rule.selector === ".vw-cell-label");
		expect(places.map(({ rule }) => onPhone(rule))).toEqual([false, true]);
		// No rule of the sheet hides the label again on a phone.
		expect(
			rules
				.filter((rule) => rule.selector.includes(".vw-cell-label"))
				.filter(onPhone)
				.some((rule) =>
					/display:none|visibility:hidden/.test(rule.declarations),
				),
		).toBe(false);
		expect(declarationsOf(".vw-only-phone", PHONE)).toBe("display:inline");
	});
});

describe("detail window", () => {
	it("is a wide window in the center of a desktop, with a body that scrolls", () => {
		const wide = declarationsOf(".vw-dialog.vw-dialog--detail");
		expect(wide).toContain("width:min(980px,94vw)");
		expect(wide).toContain("max-height:88dvh");
		expect(wide).toContain("padding:0");
		// A closed dialog must stay hidden, so the layout applies to an open one only.
		expect(declarationsOf(".vw-dialog.vw-dialog--detail[open]")).toContain(
			"display:flex",
		);
		expect(declarationsOf(".vw-dialog-body")).toContain("overflow:auto");
		// It is not a panel at one side of the window.
		expect(LISTS_CSS).not.toMatch(
			/vw-dialog--detail[^{]*\{[^}]*(?:margin-left:auto|right:0)/,
		);
	});

	it("fills the screen of a phone, inside the safe areas", () => {
		const phone = declarationsOf(".vw-dialog.vw-dialog--detail", PHONE);
		for (const part of [
			"width:100vw",
			"max-width:100vw",
			"height:100dvh",
			"max-height:100dvh",
			"margin:0",
			"border-radius:0",
		])
			expect(phone, part).toContain(part);
		expect(declarationsOf(".vw-dialog-head", PHONE)).toContain(
			"env(safe-area-inset-top)",
		);
		expect(declarationsOf(".vw-dialog-body", PHONE)).toContain(
			"env(safe-area-inset-bottom)",
		);
	});
});

describe("paging control", () => {
	it("keeps each button on one line and puts the size selector at the end", () => {
		expect(declarationsOf(".vw-paging")).toContain("flex-wrap:wrap");
		expect(declarationsOf(".vw-paging .vw-btn")).toContain(
			"white-space:nowrap",
		);
		expect(declarationsOf(".vw-paging-size")).toContain("margin-left:auto");
	});

	it("gives the size selector its own line on a phone, so the two page buttons stay on one line", () => {
		const size = declarationsOf(".vw-paging-size", PHONE);
		expect(size).toContain("flex:0 0 100%");
		expect(size).toContain("margin-left:0");
	});
});

describe("metric cards", () => {
	it("draws each metric as a card with its own surface, border and radius from the tokens", () => {
		const metric = declarationsOf(".vw-metric");
		expect(metric).toContain("border:1px solid var(--vw-hair)");
		expect(metric).toContain("border-radius:var(--vw-radius-md)");
		expect(metric).toContain("background:var(--vw-wash)");
		expect(metric).toContain("padding:12px 16px 14px");
		// A card has no shadow, no gradient and no accent color.
		expect(metric).not.toMatch(/box-shadow|gradient|accent/);
		// The group shares no rule with the table below it.
		expect(declarationsOf(".vw-metrics")).not.toContain("border");
	});

	it("gives the cards of a wide window one row of equal columns, for each count of metrics", () => {
		const row = declarationsOf(".vw-metrics");
		expect(row).toContain("display:grid");
		expect(row).toContain("grid-auto-flow:column");
		expect(row).toContain("grid-auto-columns:minmax(0,1fr)");
		expect(row).toContain("gap:12px");
		// The grid stretches each card to the height of the tallest one.
		expect(row).not.toContain("align-items");
		expect(declarationsOf(".vw-metric")).not.toContain("align-self");
	});

	it("leaves clear space between the group and the table below it", () => {
		expect(declarationsOf(".vw-metric-group")).toBe("margin:0 0 24px");
		expect(declarationsOf(".vw-metric-group", PHONE)).toBe(
			"margin-bottom:16px",
		);
	});

	it("keeps the value modest and its digits in columns", () => {
		const value = declarationsOf(".vw-metric-value");
		expect(value).toContain("font-size:20px");
		expect(value).toContain("font-variant-numeric:tabular-nums");
	});

	it("opens the help text with the pointer, with the focus and with a touch", () => {
		expect(declarationsOf(".vw-tip-text")).toContain("display:none");
		for (const selector of [
			".vw-tip:focus-within .vw-tip-text",
			".vw-tip.is-open .vw-tip-text",
		])
			expect(declarationsOf(selector), selector).toBe("display:block");
		// A touch leaves a hover state that does not end, so only a pointer that can hover
		// opens the text by hover.
		expect(declarationsOf(".vw-tip:hover .vw-tip-text")).toBe("");
		expect(declarationsOf(".vw-tip:hover .vw-tip-text", HOVER)).toBe(
			"display:block",
		);
		// Escape closes it while the pointer or the focus stays.
		expect(declarationsOf(".vw-tip.is-closed .vw-tip-text")).toBe(
			"display:none",
		);
		// The target of the button is 44 px, and its drawing is smaller.
		expect(declarationsOf(".vw-tip-btn.vw-focusable:after")).toContain(
			"inset:-9px",
		);
		expect(declarationsOf(".vw-tip-btn.vw-focusable")).toContain(
			"width:26px;height:26px",
		);
	});

	it("keeps the help text inside a phone window", () => {
		expect(declarationsOf(".vw-tip-text")).toContain(
			"max-width:min(300px,calc(100vw - 40px))",
		);
	});

	it("puts the help text of a phone below the complete metric group, so it covers no help button", () => {
		// The group is the positioned box on a phone, not one card.
		expect(declarationsOf(".vw-metrics", PHONE)).toContain("position:relative");
		expect(declarationsOf(".vw-metric", PHONE)).toContain("position:static");
		expect(declarationsOf(".vw-metrics .vw-tip-text", PHONE)).toBe(
			"top:calc(100% + 6px);left:0;right:0;width:auto;max-width:none",
		);
		// The rule for the last card of a wide window does not apply on a phone.
		const last = ".vw-metric:last-child:not(:first-child) .vw-tip-text";
		expect(declarationsOf(last)).toBe("");
		expect(declarationsOf(last, WIDE)).toBe("left:auto;right:var(--vw-cell-x)");
	});

	it("shows an even count of cards in two columns on a phone, with rows of one height", () => {
		const row = declarationsOf(".vw-metrics", PHONE);
		expect(row).toContain("grid-auto-flow:row");
		expect(row).toContain("grid-template-columns:repeat(2,minmax(0,1fr))");
		expect(row).toContain("gap:8px");
		// Each row of the grid has the height of the tallest card, also with a wrapped label.
		expect(declarationsOf(".vw-metrics")).toContain("grid-auto-rows:1fr");
		// No card of a group is wider than another one.
		expect(LISTS_CSS).not.toContain("grid-column:1/-1");
		expect(declarationsOf(".vw-metric", PHONE)).toContain(
			"padding:9px 12px 11px",
		);
		// The help button is smaller in a narrow card, and its target stays 44 px.
		expect(declarationsOf(".vw-metric .vw-tip-btn.vw-focusable", PHONE)).toBe(
			"width:22px;height:22px",
		);
		expect(
			declarationsOf(".vw-metric .vw-tip-btn.vw-focusable:after", PHONE),
		).toBe("inset:-11px");
		// No phone rule puts the value beside the label in a card of two columns.
		expect(declarationsOf(".vw-metric dd", PHONE)).toBe("");
	});

	it("shows an odd count of cards in one column on a phone: equal compact cards with the label left and the value right", () => {
		const odd = ".vw-metrics:has(>.vw-metric:last-child:nth-child(odd))";
		expect(declarationsOf(odd, PHONE)).toBe(
			"grid-template-columns:minmax(0,1fr)",
		);
		const card = declarationsOf(`${odd} .vw-metric`, PHONE);
		expect(card).toContain("grid-template-columns:minmax(0,1fr) auto");
		expect(card).toContain("align-items:center");
		expect(card).toContain("min-height:56px");
		expect(card).toContain("box-sizing:border-box");
		const value = declarationsOf(`${odd} .vw-metric dd`, PHONE);
		expect(value).toContain("justify-items:end");
		expect(value).toContain("text-align:right");
	});

	it("lets a long name without a break wrap in its cell, and not run below the end cell", () => {
		const main = declarationsOf(".vw-cell-title .vw-cell-main");
		expect(main).toContain("grid-template-columns:minmax(0,1fr)");
		expect(main).toContain("min-width:0");
	});
});

describe("removed parts", () => {
	it("has no inspector column, because a detail opens in the detail window", () => {
		expect(COMPONENTS_CSS).not.toContain(".vw-inspector");
		expect(COMPONENTS_CSS).not.toContain(".vw-columns");
	});
});

describe("client icon", () => {
	it("has an icon for each form of a client", () => {
		for (const name of ["agent", "app", "devices"] as const)
			expect(ICON_PATHS[name], name).toBeTruthy();
	});

	it("selects the icon of an agent and of an application by the kind", () => {
		expect(clientIcon({ kind: "agent", name: "Research agent" })).toBe("agent");
		expect(clientIcon({ kind: "app", name: "Notes app" })).toBe("app");
		// The kind decides, also when the name holds a device word.
		expect(clientIcon({ kind: "agent", name: "Agent on a MacBook" })).toBe(
			"agent",
		);
	});

	it("selects the form of a device from its name, because the kind does not give it", () => {
		const forms = [
			["Obsidian · iPhone", "phone"],
			["Obsidian · Pixel 9", "phone"],
			["Teléfono de pruebas", "phone"],
			["Obsidian · iPad", "tablet"],
			["Reading tablet", "tablet"],
			["Obsidian · MacBook Pro", "laptop"],
			["Studio laptop", "laptop"],
			["Portátil de pruebas", "laptop"],
			["Obsidian · Windows", "laptop"],
		] as const;
		for (const [name, form] of forms) {
			expect(clientForm({ kind: "device", name }), name).toBe(form);
			expect(clientIcon({ kind: "device", name }), name).toBe(form);
		}
	});

	it("gives a device without a known word the neutral device icon, and an unknown kind the key", () => {
		expect(clientForm({ kind: "device", name: "Synthetic" })).toBe("device");
		// A part of a word is not a device word, and a brand does not give the form.
		for (const name of [
			"Galaxy Tab S9",
			"Pharmacy reader",
			"Android TV",
			"Kitchen display",
			"Bookshelf sync",
			"Macro pad",
			"Tabletop display",
			"Telephony gateway",
			"Pixelated frame",
			"Windowsill sensor",
			"Phonebook import",
			"Computing node",
			"Linuxbox",
			"Pcap recorder",
		]) {
			expect(clientForm({ kind: "device", name }), name).toBe("device");
			expect(clientIcon({ kind: "device", name }), name).toBe("devices");
		}
		// A complete word gives the form, also with a number or a mark beside it.
		expect(clientForm({ kind: "device", name: "iPhone15" })).toBe("phone");
		expect(clientForm({ kind: "device", name: "work-PC" })).toBe("laptop");
		expect(clientForm({ kind: "device", name: "Pixel Tablet" })).toBe("tablet");
		expect(clientIcon({ kind: "device", name: "" })).toBe("devices");
		// A name is not trusted for a client without a kind.
		expect(clientForm({ kind: null, name: "iPhone" })).toBe("unknown");
		expect(clientIcon({ kind: null, name: "iPhone" })).toBe("key");
	});
});
