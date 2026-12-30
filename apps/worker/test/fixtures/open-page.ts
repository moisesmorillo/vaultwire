import worker from "@worker/index";
import { parseAttributes } from "@worker/test-fixtures/html-forms";
import { vi } from "vitest";

/** Browser click event fields needed to test stale-target activation. */
export interface OpenPageClickEvent {
	/** Cancel native link navigation when the fragment target is stale. */
	preventDefault(): void;
}

/** The shipped inline script and the attributes of each control that it reads, by element ID. */
interface ShippedPage {
	/** Content of the one inline script. */
	script: string;
	/** Attributes of the start tag of each control. */
	attributes: Map<string, Record<string, string>>;
}

/** IDs of the controls that the script looks up. */
const CONTROL_IDS = ["open", "copy", "status", "uri"] as const;

/** Return the shipped script and control attributes from the Worker response for `headers`. */
async function shippedPage(
	headers: Record<string, string>,
): Promise<ShippedPage> {
	const response = await worker.fetch(
		new Request("https://worker.invalid/open", { headers }),
	);
	const html = await response.text();
	const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
	if (scripts.length !== 1 || /<script\s/.test(html))
		throw new Error("Expected the shipped page to contain one inline script");
	const attributes = new Map<string, Record<string, string>>();
	for (const id of CONTROL_IDS) {
		const tags = Array.from(
			html.matchAll(new RegExp(`<[a-z]+\\b([^>]*\\sid="${id}"[^>]*)>`, "g")),
		);
		if (tags.length !== 1)
			throw new Error(`Expected one element with the id ${id}`);
		attributes.set(id, parseAttributes(tags[0]?.[1] ?? ""));
	}
	return { script: scripts[0]?.[1] ?? "", attributes };
}

/** Run the shipped browser script with observable browser effects. */
export async function runPage(
	hash: string,
	options: {
		clipboardAvailable?: boolean;
		clipboardReject?: boolean;
		clipboardPending?: boolean;
		navigationBlocked?: boolean;
		/** Request headers of the page, for example `accept-language`. */
		headers?: Record<string, string>;
	} = {},
) {
	const { script, attributes } = await shippedPage(options.headers ?? {});
	const elements = new Map<
		string,
		{
			href: string;
			textContent: string;
			hidden: boolean;
			disabled: boolean;
			value: string;
			ariaDisabled: string;
			tabIndex: number;
			onclick?: (event?: OpenPageClickEvent) => void | Promise<void>;
			addEventListener: (
				_name: string,
				callback: (event?: OpenPageClickEvent) => void | Promise<void>,
			) => void;
			getAttribute: (name: string) => string | null;
			removeAttribute: (name: string) => void;
			setAttribute: (name: string, value: string) => void;
			focus: ReturnType<typeof vi.fn>;
			select: ReturnType<typeof vi.fn>;
		}
	>();
	for (const id of CONTROL_IDS) {
		elements.set(id, {
			href: "",
			textContent: "",
			hidden: false,
			disabled: false,
			value: "",
			ariaDisabled: "",
			tabIndex: 0,
			/** Capture the shipped click handler for direct behavior checks. */
			addEventListener(_name: string, callback: () => void | Promise<void>) {
				this.onclick = callback;
			},
			/** Read one attribute of the served start tag, as a browser element does. */
			getAttribute(name: string) {
				return attributes.get(id)?.[name] ?? null;
			},
			/** Remove stale link targets as a browser element does. */
			removeAttribute(name: string) {
				if (name === "href") this.href = "";
				if (name === "aria-disabled") this.ariaDisabled = "";
			},
			/** Track disabled link semantics in the simulated DOM. */
			setAttribute(name: string, value: string) {
				if (name === "aria-disabled") this.ariaDisabled = value;
			},
			/** Record focus when clipboard fallback needs a manual selection. */
			focus: vi.fn(),
			/** Record text selection when clipboard fallback needs manual copy. */
			select: vi.fn(),
		});
	}
	const automaticTargets: string[] = [];
	const location = {
		hash,
		/** Record every automatic native navigation from the shipped script. */
		assign(value: string) {
			if (options.navigationBlocked) throw new Error("Navigation blocked");
			automaticTargets.push(value);
		},
	};
	let resolveClipboard: (() => void) | undefined;
	const clipboardPending = options.clipboardPending
		? new Promise<void>((resolve) => {
				resolveClipboard = resolve;
			})
		: undefined;
	const writeText = vi.fn(async () => {
		await clipboardPending;
		if (options.clipboardReject) throw new Error("Clipboard denied");
	});
	const navigator =
		options.clipboardAvailable === false ? {} : { clipboard: { writeText } };
	const hashchangeListeners = new Map<string, () => void>();
	const window = {
		/** Register the shipped page's fragment-change callback. */
		addEventListener(name: string, callback: () => void) {
			hashchangeListeners.set(name, callback);
		},
	};
	let timerId = 0;
	const timers = new Map<number, () => void>();
	const document = {
		/** Resolve the page's shipped controls from the test document. */
		getElementById(id: string) {
			return elements.get(id) ?? null;
		},
	};
	new Function(
		"document",
		"window",
		"location",
		"navigator",
		"setTimeout",
		"clearTimeout",
		script,
	)(
		document,
		window,
		location,
		navigator,
		(callback: () => void) => {
			const id = ++timerId;
			timers.set(id, callback);
			return id;
		},
		(id: number) => timers.delete(id),
	);
	return {
		elements,
		automaticTargets,
		navigator,
		writeText,
		/** Resolve the pending clipboard write promise. */
		resolveClipboard() {
			resolveClipboard?.();
		},
		/** Change the live fragment without delivering its queued event. */
		setHash(nextHash: string) {
			location.hash = nextHash;
		},
		/** Deliver the queued hashchange event to the shipped handler. */
		dispatchHashchange() {
			hashchangeListeners.get("hashchange")?.();
		},
		/** Change the fragment and deliver its event immediately. */
		changeHash(nextHash: string) {
			location.hash = nextHash;
			hashchangeListeners.get("hashchange")?.();
		},
		/** Run each pending timer once in registration order. */
		runTimers() {
			for (const [id, callback] of timers) {
				timers.delete(id);
				callback();
			}
		},
	};
}
