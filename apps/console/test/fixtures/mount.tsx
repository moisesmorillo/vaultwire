/**
 * Mount of the console application in the DOM test environment, with a fake API and small
 * queries by role and accessible name.
 * @packageDocumentation
 */
import { App } from "@console/app";
import { type FakeServer, fakeServer } from "@console/test-fixtures/server";
import { render } from "preact";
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

/** A mounted application. */
export interface Mounted {
	/** The fake API of the application. */
	server: FakeServer;
	/** Element that holds the application. */
	root: HTMLElement;
	/** Remove the application from the document. */
	unmount(): Promise<void>;
}

/** Options of a mount. */
export interface MountOptions {
	/** Fake API to use. The default has synthetic data for each read. */
	server?: FakeServer;
	/** Width of the window in CSS pixels. The default is a desktop width. */
	width?: number;
	/** Milliseconds between two loads of the visible screen. The default never loads again. */
	pollInterval?: number;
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
	control.setURL(`${ORIGIN}${path}`);
	control.setViewport({ width: options.width ?? 1440, height: 900 });
	document.body.innerHTML = '<div id="app"></div>';
	const root = document.getElementById("app") as HTMLElement;
	const server = options.server ?? fakeServer();
	await act(async () => {
		render(
			<App api={server.api} pollInterval={options.pollInterval ?? 0} />,
			root,
		);
	});
	await settle();
	return {
		server,
		root,
		/** Unmount and let the cleanup effects run. */
		async unmount() {
			await act(async () => {
				render(null, root);
			});
		},
	};
}

/** Accessible name of an element: its label, else its text with single spaces. */
export function nameOf(element: Element): string {
	const labelled = element.getAttribute("aria-labelledby");
	const label =
		element.getAttribute("aria-label") ??
		(labelled ? document.getElementById(labelled)?.textContent : null) ??
		element.textContent ??
		"";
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
	textbox: "input:not([type=checkbox]):not([type=number])",
	spinbutton: "input[type=number]",
	combobox: "select",
	row: "tbody tr",
	navigation: "nav",
	complementary: "aside",
	list: "ul,ol",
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

/** Write a value in a text or number field, as typing does, and wait. */
export async function type(element: HTMLElement, value: string): Promise<void> {
	await act(async () => {
		(element as HTMLInputElement).value = value;
		element.dispatchEvent(new Event("input", { bubbles: true }));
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
