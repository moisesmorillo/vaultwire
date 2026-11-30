import { env } from "cloudflare:test";
import { createHash } from "node:crypto";
import { formatObsidianUri } from "@vaultwire/protocol";
import worker from "@worker/index";
import { describe, expect, it, vi } from "vitest";

/** Return the shipped inline script from the Worker response. */
async function shippedScript(): Promise<string> {
	const response = await worker.fetch(
		new Request("https://worker.invalid/open"),
	);
	const html = await response.text();
	const match = html.match(/<script>([\s\S]*?)<\/script>/);
	if (!match)
		throw new Error("Expected the shipped page to contain one inline script");
	return match[1];
}

/** Run the shipped browser script with observable browser effects. */
async function runPage(
	hash: string,
	options: {
		clipboardAvailable?: boolean;
		clipboardReject?: boolean;
		clipboardPending?: boolean;
		navigationBlocked?: boolean;
	} = {},
) {
	const script = await shippedScript();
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
			onclick?: () => void | Promise<void>;
			addEventListener: (
				_name: string,
				callback: () => void | Promise<void>,
			) => void;
			removeAttribute: (name: string) => void;
			setAttribute: (name: string, value: string) => void;
			focus: ReturnType<typeof vi.fn>;
			select: ReturnType<typeof vi.fn>;
		}
	>();
	for (const id of ["open", "copy", "status", "uri"]) {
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
		/** Set the fragment and dispatch the synthetic hashchange event. */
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

describe("public note open page", () => {
	it("serves one static page for GET and headers only for HEAD", async () => {
		const get = await worker.fetch(new Request("https://worker.invalid/open"));
		const head = await worker.fetch(
			new Request("https://worker.invalid/open", { method: "HEAD" }),
		);
		expect(get.status).toBe(200);
		expect(get.headers.get("content-type")).toContain("text/html");
		expect(head.status).toBe(200);
		expect(head.headers.get("content-security-policy")).toBe(
			get.headers.get("content-security-policy"),
		);
		expect(await head.text()).toBe("");
		expect(
			(
				await worker.fetch(
					new Request("https://worker.invalid/open", { method: "POST" }),
				)
			).status,
		).toBe(404);
	});

	it("opens a canonical nested path once and keeps the manual and copy targets", async () => {
		const result = await runPage("#file=Folder%2FCaf%C3%A9%20%2525.md");
		result.runTimers();
		const uri = "obsidian://open?file=Folder%2FCaf%C3%A9%20%2525.md";
		expect(uri).toBe(formatObsidianUri("Folder/Café %25.md"));
		expect(result.automaticTargets).toEqual([uri]);
		expect(result.elements.get("open")?.href).toBe(uri);
		expect(result.elements.get("copy")?.hidden).toBe(false);
	});

	it.each([
		["#file=%ZZ", "malformed escape"],
		["#file=Folder%252F..%252Fsecret.md", "double encoded traversal"],
		["#file=Folder%2F..%2Fsecret.md", "traversal"],
		["#file=Folder%2Fname%23heading.md", "fragment ambiguity"],
		["#file=one.md&file=two.md", "duplicate key"],
		["#file=one.md&other=x", "unknown key"],
		["#file=", "empty path"],
	])("fails closed for %s (%s)", async (hash) => {
		const result = await runPage(hash);
		expect(result.automaticTargets).toEqual([]);
		expect(result.elements.get("open")?.href).toBe("");
		expect(result.elements.get("open")?.ariaDisabled).toBe("true");
		expect(result.elements.get("copy")?.hidden).toBe(true);
		expect(result.elements.get("copy")?.disabled).toBe(true);
		expect(result.elements.get("uri")?.value).toBe("");
	});

	it("does not send the fragment to the Worker and applies page security headers", async () => {
		const response = await worker.fetch(
			new Request("https://worker.invalid/open#file=private.md"),
		);
		const text = await response.text();
		const script = text.match(/<script>([\s\S]*?)<\/script>/)?.[1];
		const policy = response.headers.get("content-security-policy") ?? "";
		const expectedHash = createHash("sha256")
			.update(script ?? "")
			.digest("base64");
		expect(policy).toContain(`script-src 'sha256-${expectedHash}'`);
		expect(policy).toContain("default-src 'none'");
		expect(response.headers.get("x-robots-tag")).toContain("noindex");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(text).not.toContain("private.md");
	});

	it("copies the native URI when clipboard access works", async () => {
		const result = await runPage("#file=Sync%20Test.md");
		const copy = result.elements.get("copy");
		await copy?.onclick?.();
		if (!result.navigator.clipboard)
			throw new Error("Expected clipboard support");
		expect(result.navigator.clipboard.writeText).toHaveBeenCalledWith(
			"obsidian://open?file=Sync%20Test.md",
		);
	});

	it("keeps a selectable manual URI when clipboard support is missing", async () => {
		const result = await runPage("#file=Sync%20Test.md", {
			clipboardAvailable: false,
		});
		const copy = result.elements.get("copy");
		await copy?.onclick?.();
		expect(result.elements.get("uri")?.value).toBe(
			"obsidian://open?file=Sync%20Test.md",
		);
		expect(result.elements.get("status")?.textContent).toContain(
			"Copy is unavailable",
		);
		expect(result.elements.get("uri")?.focus).toHaveBeenCalledOnce();
		expect(result.elements.get("uri")?.select).toHaveBeenCalledOnce();
	});

	it("tracks target changes and cancels navigation for an old target", async () => {
		const result = await runPage("#file=First.md");
		result.changeHash("#file=Second.md");
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Second.md",
		);
		expect(result.elements.get("uri")?.value).toBe(
			"obsidian://open?file=Second.md",
		);
		result.runTimers();
		expect(result.automaticTargets).toEqual(["obsidian://open?file=Second.md"]);
	});

	it("clears stale controls and timers when a valid target becomes invalid", async () => {
		const result = await runPage("#file=First.md");
		result.changeHash("#file=First.md&file=Second.md");
		expect(result.elements.get("open")?.href).toBe("");
		expect(result.elements.get("open")?.ariaDisabled).toBe("true");
		expect(result.elements.get("copy")?.disabled).toBe(true);
		expect(result.elements.get("uri")?.value).toBe("");
		result.runTimers();
		expect(result.automaticTargets).toEqual([]);
	});

	it("recovers to a valid target with manual controls after an invalid fragment", async () => {
		const result = await runPage("#file=First.md&unknown=x");
		result.changeHash("#file=Recovered%20Note.md");
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Recovered%20Note.md",
		);
		const copy = result.elements.get("copy");
		await copy?.onclick?.();
		expect(result.writeText).toHaveBeenCalledWith(
			"obsidian://open?file=Recovered%20Note.md",
		);
		result.runTimers();
		expect(result.automaticTargets).toEqual([
			"obsidian://open?file=Recovered%20Note.md",
		]);
	});

	it("does not show stale clipboard completion after a fragment change", async () => {
		const result = await runPage("#file=First.md", {
			clipboardPending: true,
		});
		const completion = result.elements.get("copy")?.onclick?.();
		result.changeHash("#file=Second.md");
		result.resolveClipboard();
		await completion;
		expect(result.elements.get("status")?.textContent).toContain(
			"If Obsidian is not ready",
		);
		expect(result.elements.get("uri")?.value).toBe(
			"obsidian://open?file=Second.md",
		);
	});

	it("limits automatic handoff to one attempt per target", async () => {
		const result = await runPage("#file=First.md");
		result.runTimers();
		result.changeHash("#file=Second.md");
		result.runTimers();
		result.changeHash("#file=First.md");
		result.runTimers();
		expect(result.automaticTargets).toEqual([
			"obsidian://open?file=First.md",
			"obsidian://open?file=Second.md",
		]);
	});

	it("keeps the manual link when automatic navigation is blocked", async () => {
		const result = await runPage("#file=Sync%20Test.md", {
			navigationBlocked: true,
		});
		result.runTimers();
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Sync%20Test.md",
		);
		expect(result.elements.get("status")?.textContent).toContain(
			"Automatic open was blocked",
		);
	});

	it("uses focus and selection when clipboard writes fail", async () => {
		const result = await runPage("#file=Sync%20Test.md", {
			clipboardReject: true,
		});
		await result.elements.get("copy")?.onclick?.();
		expect(result.elements.get("uri")?.focus).toHaveBeenCalledOnce();
		expect(result.elements.get("uri")?.select).toHaveBeenCalledOnce();
	});

	it("keeps unsupported methods on the existing Worker route", async () => {
		const openResponse = await worker.fetch(
			new Request("https://worker.invalid/open", { method: "POST" }),
			env,
		);
		const fallbackResponse = await worker.fetch(
			new Request("https://worker.invalid/unrecognized", {
				method: "POST",
			}),
			env,
		);
		expect(openResponse.status).toBe(fallbackResponse.status);
		expect(await openResponse.text()).toBe(await fallbackResponse.text());
	});
});
