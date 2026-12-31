/**
 * A small element model for the settings tab and status panel tests. The repository has no DOM
 * library, so the tests render into this model and read roles, names, text and state from it.
 */

/** Event passed to a captured listener. Only the members that the plugin reads exist. */
export interface FakeEvent {
	/** Key name of a keyboard event, or an empty string. */
	key: string;
	/** Records that the default browser action must not run. */
	preventDefault(): void;
}

/** Listener stored by {@link FakeElement.addEventListener}. It may be asynchronous. */
type FakeListener = (event: FakeEvent) => unknown;

/** Focus owner shared by every element of one test. Reset it with {@link resetFakeDocument}. */
let activeElement: FakeElement | null = null;

/** One attribute test of a compound selector: the name, and the value when the selector gives one. */
interface AttributeTest {
	name: string;
	value: string | null;
}

/** One compound selector: an optional tag, classes and attribute tests that must all match. */
interface CompoundSelector {
	tag: string | null;
	classes: string[];
	attributes: AttributeTest[];
}

/**
 * Parses one compound selector such as `button.vw-tab[aria-selected="true"]`. Combinators and
 * pseudo-classes are not supported, and the function throws on them, so a test cannot pass by
 * a selector that this model reads wrongly.
 */
function parseCompound(selector: string): CompoundSelector {
	const pattern =
		/^([a-z0-9]+)?((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/i;
	const match = pattern.exec(selector.trim());
	if (!match) throw new Error(`Unsupported test selector: ${selector}`);
	const [, tag, classes = "", attributes = ""] = match;
	return {
		tag: tag ? tag.toLowerCase() : null,
		classes: classes.split(".").filter(Boolean),
		attributes: [...attributes.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map(
			(item) => ({ name: item[1] ?? "", value: item[2] ?? null }),
		),
	};
}

/** Minimal element with children, attributes, classes, listeners, text and focus. */
export class FakeElement {
	/** Child elements in render order. */
	readonly children: FakeElement[] = [];
	/** Parent element, or null when the element is detached. */
	parent: FakeElement | null = null;
	/** Mirrors the `hidden` property of an HTML element. */
	hidden = false;
	/**
	 * Mirrors the `isConnected` property. The fake has no page, so each element counts as
	 * connected until a test sets false to model an element that left the page.
	 */
	isConnected = true;
	/** Mirrors the `disabled` property of a form control. */
	disabled = false;
	/** Mirrors the `type` property of a button. */
	type = "";
	/** Mirrors the `href` property of a link. */
	href = "";
	/** Mirrors the `target` property of a link. */
	target = "";
	/** Mirrors the `rel` property of a link. */
	rel = "";
	/** Mirrors the `id` property. */
	id = "";
	/** Mirrors the `className` property. */
	className = "";
	/** Mirrors the `tabIndex` property. */
	tabIndex = 0;
	/** Text set directly on this element. Children add their own text. */
	private ownText = "";
	private readonly attributes = new Map<string, string>();
	private readonly listeners = new Map<string, FakeListener[]>();

	/** Creates one detached element. `tagName` is stored in lower case. */
	constructor(readonly tagName: string) {
		this.tagName = tagName.toLowerCase();
	}

	/** Own text followed by the text of each child, as the DOM `textContent` getter gives it. */
	get textContent(): string {
		return (
			this.ownText + this.children.map((child) => child.textContent).join("")
		);
	}

	/** Replaces every child with one text, as the DOM `textContent` setter does. */
	set textContent(value: string) {
		this.replaceChildren();
		this.ownText = value;
	}

	/** Class operations that the plugin uses. They read and write {@link className}. */
	get classList() {
		/** Reads the current class names, without empty entries. */
		const names = () => this.className.split(/\s+/).filter(Boolean);
		return {
			/** Adds each class that is not yet present. */
			add: (...added: string[]) => {
				this.className = [...new Set([...names(), ...added])].join(" ");
			},
			/** Removes each named class. */
			remove: (...removed: string[]) => {
				this.className = names()
					.filter((name) => !removed.includes(name))
					.join(" ");
			},
			/** Tells if the class is present. */
			contains: (name: string) => names().includes(name),
			/** Sets or flips one class and returns its new presence. */
			toggle: (name: string, force?: boolean) => {
				const next = force ?? !names().includes(name);
				if (next) this.classList.add(name);
				else this.classList.remove(name);
				return next;
			},
		};
	}

	/** Appends elements, and text as own text, in the given order. */
	append(...items: Array<FakeElement | string>): void {
		for (const item of items) {
			if (typeof item === "string") {
				this.ownText += item;
				continue;
			}
			item.remove();
			item.parent = this;
			this.children.push(item);
		}
	}

	/** Puts elements before the current children, in the given order. Own text stays first. */
	prepend(...items: FakeElement[]): void {
		for (const item of [...items].reverse()) {
			item.remove();
			item.parent = this;
			this.children.unshift(item);
		}
	}

	/** Removes the own text and every child, then appends the given items. */
	replaceChildren(...items: Array<FakeElement | string>): void {
		for (const child of this.children) child.parent = null;
		this.children.splice(0);
		this.ownText = "";
		this.append(...items);
	}

	/** Obsidian helper: removes every child. */
	empty(): void {
		this.replaceChildren();
	}

	/** Obsidian helper: replaces the text. */
	setText(text: string): void {
		this.textContent = text;
	}

	/** Obsidian helper: creates, fills and appends one child element. */
	createEl(tag: string, options: { text?: string; cls?: string } = {}) {
		const element = new FakeElement(tag);
		if (options.text !== undefined) element.textContent = options.text;
		if (options.cls) element.className = options.cls;
		this.append(element);
		return element;
	}

	/** Detaches this element from its parent. A detached element stays readable. */
	remove(): void {
		if (!this.parent) return;
		const index = this.parent.children.indexOf(this);
		if (index >= 0) this.parent.children.splice(index, 1);
		this.parent = null;
	}

	/** Stores one attribute. `class` and `id` also write their properties. */
	setAttribute(name: string, value: string): void {
		if (name === "class") this.className = value;
		else if (name === "id") this.id = value;
		this.attributes.set(name, value);
	}

	/** Reads one attribute, or null when it is absent. */
	getAttribute(name: string): string | null {
		if (name === "class") return this.className || null;
		if (name === "id") return this.id || null;
		return this.attributes.get(name) ?? null;
	}

	/** Removes one attribute. */
	removeAttribute(name: string): void {
		this.attributes.delete(name);
	}

	/** Tells if the attribute is present. */
	hasAttribute(name: string): boolean {
		return this.getAttribute(name) !== null;
	}

	/** Adds one listener. Several listeners of one event run in the order of registration. */
	addEventListener(name: string, listener: FakeListener): void {
		const listeners = this.listeners.get(name) ?? [];
		listeners.push(listener);
		this.listeners.set(name, listeners);
	}

	/**
	 * Runs the listeners of one event on this element only. Returns false when a listener
	 * prevented the default action. `results` gets what each listener returned, so a test can
	 * await an asynchronous handler.
	 */
	dispatch(
		name: string,
		init: Partial<FakeEvent> = {},
		results: unknown[] = [],
	): boolean {
		let prevented = false;
		const event: FakeEvent = {
			key: init.key ?? "",
			preventDefault: () => {
				prevented = true;
			},
		};
		for (const listener of this.listeners.get(name) ?? [])
			results.push(listener(event));
		return !prevented;
	}

	/**
	 * Sends one click, unless the control is disabled or hidden, as a person cannot click such a
	 * control. Returns false when default was prevented.
	 */
	click(): boolean {
		if (this.disabled || !this.isVisible()) return true;
		return this.dispatch("click");
	}

	/** Sends one click and waits for each asynchronous listener. */
	async clickAndWait(): Promise<void> {
		if (this.disabled || !this.isVisible()) return;
		const results: unknown[] = [];
		this.dispatch("click", {}, results);
		await Promise.all(results);
	}

	/** Options of the last `focus` call, or null when the call gave none. */
	focusOptions: { preventScroll?: boolean } | null = null;

	/** Mirrors the `scrollTop` property. The fake has no layout, so any value stays. */
	scrollTop = 0;

	/** Gives keyboard focus to this element and records the options of the call. */
	focus(options?: { preventScroll?: boolean }): void {
		this.focusOptions = options ?? null;
		activeElement = this;
	}

	/** Tells if `element` is this element or one of its descendants. */
	contains(element: unknown): boolean {
		if (element === this) return true;
		return this.children.some((child) => child.contains(element));
	}

	/** Tells if this element is attached below `root`, or is `root`. */
	isWithin(root: FakeElement): boolean {
		return root.contains(this);
	}

	/** Every descendant in document order, without this element. */
	descendants(): FakeElement[] {
		return this.children.flatMap((child) => [child, ...child.descendants()]);
	}

	/** Tells if this element matches one compound selector. */
	matches(selector: string): boolean {
		const compound = parseCompound(selector);
		if (compound.tag && compound.tag !== this.tagName) return false;
		if (!compound.classes.every((name) => this.classList.contains(name)))
			return false;
		return compound.attributes.every(({ name, value }) => {
			const actual = this.getAttribute(name);
			return value === null ? actual !== null : actual === value;
		});
	}

	/** Descendants that match one of the comma-separated compound selectors, in document order. */
	querySelectorAll(selectors: string): FakeElement[] {
		const list = selectors.split(",");
		return this.descendants().filter((element) =>
			list.some((selector) => element.matches(selector)),
		);
	}

	/** First descendant that matches, or null. */
	querySelector(selectors: string): FakeElement | null {
		return this.querySelectorAll(selectors)[0] ?? null;
	}

	/** This element or a descendant: the visible button with the exact accessible label, or null. */
	findButton(label: string): FakeElement | null {
		return (
			[this, ...this.descendants()].find(
				(element) =>
					element.tagName === "button" &&
					element.isVisible() &&
					element.getAttribute("aria-label") === label,
			) ?? null
		);
	}

	/**
	 * Text of each visible element that holds text of its own, in document order. An element
	 * inside a `hidden` ancestor is not visible. Use it to assert what the owner can read.
	 */
	texts(): string[] {
		if (this.hidden) return [];
		const own = this.ownText ? [this.textContent] : [];
		return [...own, ...this.children.flatMap((child) => child.texts())];
	}

	/** Tells if this element and each ancestor up to the root are not `hidden`. */
	isVisible(): boolean {
		if (this.hidden) return false;
		return this.parent ? this.parent.isVisible() : true;
	}
}

/** Listeners of the fake document by event name. Reset them with {@link resetFakeDocument}. */
const documentListeners = new Map<string, Array<() => void>>();

/** Visibility of the fake document. See {@link setFakeDocumentHidden}. */
let documentHidden = false;

/** The `document` members that the plugin reads, backed by {@link FakeElement}. */
export const fakeDocument = {
	/** True while the fake page is not visible, as `document.hidden`. */
	get hidden(): boolean {
		return documentHidden;
	},
	/** Adds one document listener. Listeners of one event run in the order of registration. */
	addEventListener(name: string, listener: () => void): void {
		documentListeners.set(name, [
			...(documentListeners.get(name) ?? []),
			listener,
		]);
	},
	/** Removes one document listener by identity. An unknown listener changes nothing. */
	removeEventListener(name: string, listener: () => void): void {
		documentListeners.set(
			name,
			(documentListeners.get(name) ?? []).filter((item) => item !== listener),
		);
	},
	/** Element that has keyboard focus, or null. */
	get activeElement(): FakeElement | null {
		return activeElement;
	},
	/** Creates one detached HTML element. */
	createElement(tagName: string): FakeElement {
		return new FakeElement(tagName);
	},
	/** Creates one detached element of another namespace, such as SVG. The namespace is not kept. */
	createElementNS(_namespace: string, tagName: string): FakeElement {
		return new FakeElement(tagName);
	},
};

/** Hides or shows the fake page, then runs each `visibilitychange` listener, as a browser does. */
export function setFakeDocumentHidden(hidden: boolean): void {
	documentHidden = hidden;
	for (const listener of [...(documentListeners.get("visibilitychange") ?? [])])
		listener();
}

/** Count of the listeners of one event of the fake document. */
export function countFakeDocumentListeners(name: string): number {
	return documentListeners.get(name)?.length ?? 0;
}

/** Clears the shared focus owner, the document listeners and the hidden state. Call it after each test. */
export function resetFakeDocument(): void {
	activeElement = null;
	documentListeners.clear();
	documentHidden = false;
}
