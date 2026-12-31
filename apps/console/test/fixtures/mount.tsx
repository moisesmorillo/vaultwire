/**
 * Mount of the console application in the DOM test environment, with a fake API and small
 * queries by role and accessible name.
 * @packageDocumentation
 */
import { App } from "@console/app";
import { PREFERENCES_CACHE_KEY } from "@console/preferences";
import { type FakeServer, fakeServer } from "@console/test-fixtures/server";
import { options, render } from "preact";
import { act } from "preact/test-utils";

/** Origin of the synthetic service. */
export const ORIGIN = "https://vault.example";

/** Controls that happy-dom adds to its window. */
interface TestWindow {
	happyDOM: {
		setURL(url: string): void;
		setViewport(viewport: { width: number; height: number }): void;
	};
}

/** Instant of the time zone offsets in a test: 2026-01-15 12:00 UTC, in the northern winter. */
export const ZONE_INSTANT = Date.UTC(2026, 0, 15, 12);

/** A mounted application. */
export interface Mounted {
	/** The fake API of the application. */
	server: FakeServer;
	/** Element that holds the application. */
	root: HTMLElement;
	/** Remove the application from the document. */
	unmount(): Promise<void>;
	/**
	 * Wait until a load of the visible screen started after the call and ended. It needs a
	 * `pollInterval`.
	 */
	poll(): Promise<void>;
}

/** Root of the application that the last mount made. The next mount removes it first. */
let mounted: HTMLElement | null = null;

/** Options of a mount. */
export interface MountOptions {
	/** Fake API to use. The default has synthetic data for each read. */
	server?: FakeServer;
	/** Width of the window in CSS pixels. The default is a desktop width. */
	width?: number;
	/** Milliseconds between two loads of the visible screen. The default never loads again. */
	pollInterval?: number;
	/** Milliseconds before a new read of the session facts. The default never reads again. */
	sessionRetry?: number;
	/** Most milliseconds of one read of the session facts. The default is the product limit. */
	sessionTimeLimit?: number;
	/**
	 * Instant of the time zone offsets of the Profile, in milliseconds. The default is
	 * {@link ZONE_INSTANT}, so no test reads the clock for an offset.
	 */
	zoneInstant?: number;
	/**
	 * Keep the last known owner preferences that an earlier mount, or the test, left in the local
	 * storage. The default removes them, so each mount starts from its document and its server.
	 */
	keepPreferences?: boolean;
}

/** Let promises, timers of zero delay and Preact effects settle. */
export async function settle(): Promise<void> {
	for (let turn = 0; turn < 4; turn += 1)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
}

/** Mount the application at a console path and wait for its first data. */
export async function mount(
	path: string,
	options: MountOptions = {},
): Promise<Mounted> {
	const control = (window as unknown as TestWindow).happyDOM;
	// An application from an earlier mount must not keep its timers and listeners.
	if (mounted) {
		const old = mounted;
		await act(async () => {
			render(null, old);
		});
	}
	if (!options.keepPreferences) localStorage.removeItem(PREFERENCES_CACHE_KEY);
	control.setURL(`${ORIGIN}${path}`);
	// `setURL` moves the location and not the history entry. Without this line, a later
	// `history.back()` opens the URL that an earlier test left in the entry.
	history.replaceState(null, "", `${ORIGIN}${path}`);
	control.setViewport({ width: options.width ?? 1440, height: 900 });
	document.body.innerHTML = '<div id="app"></div>';
	const root = document.getElementById("app") as HTMLElement;
	const server = options.server ?? fakeServer();
	await act(async () => {
		render(
			<App
				api={server.api}
				pollInterval={options.pollInterval ?? 0}
				sessionRetry={options.sessionRetry ?? 0}
				zoneInstant={options.zoneInstant ?? ZONE_INSTANT}
				{...(options.sessionTimeLimit === undefined
					? {}
					: { sessionTimeLimit: options.sessionTimeLimit })}
			/>,
			root,
		);
	});
	await settle();
	mounted = root;
	return {
		server,
		root,
		/**
		 * Wait until a load started after this call, then let it and its render settle. A count
		 * of intervals is not enough: a slow machine or a longer wait after a failed load moves
		 * the next load.
		 */
		async poll() {
			if (!options.pollInterval) throw new Error("This mount does not poll");
			const wait = options.pollInterval + 15;
			const before = server.reads.length;
			for (let turn = 0; turn < 60; turn += 1) {
				await act(async () => {
					await new Promise((resolve) => setTimeout(resolve, wait));
				});
				if (server.reads.length > before) break;
			}
			if (server.reads.length === before)
				throw new Error("No load started in the time of 60 intervals");
			await settle();
		},
		/** Unmount and let the cleanup effects run. */
		async unmount() {
			await act(async () => {
				render(null, root);
			});
		},
	};
}

/** Text of an element, with one space between its text nodes, as a screen reader reads it. */
function spokenText(element: Element): string {
	const parts: string[] = [];
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode())
		parts.push(node.textContent ?? "");
	return parts.join(" ");
}

/** Text content of an element with single spaces, also when the element has a label. */
export function textOf(element: Element): string {
	return spokenText(element).replace(/\s+/g, " ").trim();
}

/**
 * Text of a table cell as a wide window shows it: without the spoken column name and without
 * the text that only the phone layout shows.
 */
export function cellText(cell: Element): string {
	const copy = cell.cloneNode(true) as Element;
	for (const hidden of copy.querySelectorAll(".vw-cell-label,.vw-only-phone"))
		hidden.remove();
	return textOf(copy);
}

/** Find the table row of one list item by its id. Throws when the list has no such row. */
export function rowOf(id: string): HTMLElement {
	const row = Array.from(
		document.querySelectorAll<HTMLElement>("tr[data-row]"),
	).find((item) => item.dataset.row === id);
	if (!row) throw new Error(`No row ${id}`);
	return row;
}

/** Accessible name of an element: its label, else its text with single spaces. */
export function nameOf(element: Element): string {
	const labelled = element.getAttribute("aria-labelledby");
	const target = labelled ? document.getElementById(labelled) : null;
	const label =
		element.getAttribute("aria-label") ?? spokenText(target ?? element);
	return label.replace(/\s+/g, " ").trim();
}

/** CSS selector of each role that the tests query. */
const ROLE_SELECTORS: Readonly<Record<string, string>> = {
	button: "button:not([role])",
	link: "a[href]",
	heading: "h1,h2,h3",
	checkbox: "input[type=checkbox]",
	switch: "[role=switch]",
	tab: "[role=tab]",
	alert: "[role=alert]",
	status: "[role=status]",
	dialog: "dialog[open]",
	meter: "[role=meter]",
	textbox: "input:not([type=checkbox]):not([type=number])",
	spinbutton: "input[type=number]",
	combobox: "select,[role=combobox]",
	listbox: "[role=listbox]",
	option: "[role=option]",
	row: "tbody tr",
	columnheader: "thead th",
	progressbar: "progress,[role=progressbar]",
	navigation: "nav",
	complementary: "aside",
	list: "ul,ol",
	menu: "[role=menu]",
	menuitem: "[role=menuitem]",
};

/** Name of a form control: its own label, else the text of the label element around it. */
function controlName(element: Element): string {
	if (element.hasAttribute("aria-label")) return nameOf(element);
	const id = element.getAttribute("id");
	const label =
		element.closest("label") ??
		(id ? document.querySelector(`label[for="${id}"]`) : null);
	return label ? nameOf(label) : nameOf(element);
}

/** Find each element of a role, in document order. `name` filters by accessible name. */
export function allByRole(
	role: string,
	name?: string | RegExp,
	within: ParentNode = document,
): HTMLElement[] {
	const selector = ROLE_SELECTORS[role];
	if (!selector) throw new Error(`The tests do not know the role ${role}`);
	const form = ["checkbox", "textbox", "spinbutton", "combobox"].includes(role);
	return Array.from(within.querySelectorAll<HTMLElement>(selector)).filter(
		(element) => {
			if (name === undefined) return true;
			const text = form ? controlName(element) : nameOf(element);
			return typeof name === "string" ? text === name : name.test(text);
		},
	);
}

/** Find the one element of a role and name. Throws when none or more than one exists. */
export function byRole(
	role: string,
	name?: string | RegExp,
	within: ParentNode = document,
): HTMLElement {
	const found = allByRole(role, name, within);
	if (found.length !== 1)
		throw new Error(
			`Expected one ${role} ${String(name ?? "")}, found ${found.length}: ${found
				.map(nameOf)
				.join(" | ")}`,
		);
	return found[0] as HTMLElement;
}

/** Click an element and wait for the application to settle. */
export async function click(element: HTMLElement): Promise<void> {
	await act(async () => {
		element.click();
	});
	await settle();
}

/** Move the keyboard focus to an element, as Tab or a pointer press does, and wait. */
export async function focus(element: HTMLElement): Promise<void> {
	await act(async () => {
		element.focus();
	});
	await settle();
}

/** Write a value in a text or number field, as typing does, and wait. */
export async function type(element: HTMLElement, value: string): Promise<void> {
	await act(async () => {
		(element as HTMLInputElement).value = value;
		element.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await settle();
}

/**
 * Type text as a keyboard does it in a browser that dropped the selection: each character goes
 * after the text that the field shows, with the key event and the input event of an insertion.
 */
export async function keyIn(element: HTMLElement, text: string): Promise<void> {
	const field = element as HTMLInputElement;
	for (const data of text)
		await act(async () => {
			field.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: data,
					bubbles: true,
					cancelable: true,
				}),
			);
			field.value = `${field.value}${data}`;
			field.dispatchEvent(
				new InputEvent("input", {
					bubbles: true,
					data,
					inputType: "insertText",
				}),
			);
		});
	await settle();
}

/** Select a value in a select element and wait. */
export async function choose(
	element: HTMLElement,
	value: string,
): Promise<void> {
	await act(async () => {
		(element as HTMLSelectElement).value = value;
		element.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await settle();
}

/** Press a key on an element, or on the document, and wait. */
export async function press(
	key: string,
	target: EventTarget = document,
): Promise<void> {
	await act(async () => {
		target.dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});
	await settle();
}

/** Text of the main content, with single spaces. */
export function mainText(): string {
	return nameOf(document.getElementById("vw-main") as HTMLElement);
}

/**
 * Tell if an action control refuses a click now. A blocked control has `aria-disabled` and stays
 * in the focus order. It must never have the `disabled` attribute, which drops the focus.
 */
export function blocked(element: HTMLElement): boolean {
	if ((element as HTMLButtonElement).disabled)
		throw new Error(
			`${nameOf(element)} is disabled, so it cannot hold the focus`,
		);
	return element.getAttribute("aria-disabled") === "true";
}

/**
 * Run `send` while Preact renders each state change at once. A browser renders between two
 * listeners of one real event, so a control that a listener removes is not in the document when
 * the event arrives at an outer listener. A dispatched test event has no such render.
 */
function withRenderBetweenListeners(send: () => void): void {
	const before = options.debounceRendering;
	options.debounceRendering = (callback) => callback();
	try {
		send();
	} finally {
		options.debounceRendering = before;
	}
}

/**
 * Click an element as a pointer does: the press, the release and the click, each with bubbling,
 * and a render between the listeners of each event. Then wait for the application to settle.
 */
export async function pointerClick(element: HTMLElement): Promise<void> {
	withRenderBetweenListeners(() => {
		for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
			element.dispatchEvent(
				new MouseEvent(type, { bubbles: true, cancelable: true }),
			);
		// A control that the press removed gets no click.
		if (element.isConnected)
			element.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
	});
	await settle();
}

/**
 * Press Enter on an element as a keyboard does: the key, then the click that a browser sends to
 * a button, with a render between the listeners of each event. Then wait.
 */
export async function enterKey(element: HTMLElement): Promise<void> {
	withRenderBetweenListeners(() => {
		const down = new KeyboardEvent("keydown", {
			key: "Enter",
			bubbles: true,
			cancelable: true,
		});
		element.dispatchEvent(down);
		if (!down.defaultPrevented && element.tagName === "BUTTON")
			element.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
	});
	await settle();
}
