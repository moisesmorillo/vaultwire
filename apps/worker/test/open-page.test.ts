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
	clipboardAvailable = true,
	navigationBlocked = false,
) {
	const script = await shippedScript();
	const elements = new Map<
		string,
		{
			href: string;
			textContent: string;
			hidden: boolean;
			value: string;
			onclick?: () => void;
			addEventListener: (_name: string, callback: () => void) => void;
			focus: () => void;
			select: () => void;
		}
	>();
	for (const id of ["open", "copy", "status", "uri"]) {
		elements.set(id, {
			href: "",
			textContent: "",
			hidden: false,
			value: "",
			/** Capture the shipped click handler for direct behavior checks. */
			addEventListener(_name: string, callback: () => void) {
				this.onclick = callback;
			},
			/** Track focus-compatible fallback behavior without a browser UI. */
			focus() {},
			/** Track selection-compatible fallback behavior without a browser UI. */
			select() {},
		});
	}
	const automaticTargets: string[] = [];
	const location = {
		hash,
		/** Record every automatic native navigation from the shipped script. */
		assign(value: string) {
			if (navigationBlocked) throw new Error("Navigation blocked");
			automaticTargets.push(value);
		},
	};
	const navigator = clipboardAvailable
		? { clipboard: { writeText: vi.fn(async () => undefined) } }
		: {};
	const document = {
		/** Resolve the page's shipped controls from the test document. */
		getElementById(id: string) {
			return elements.get(id) ?? null;
		},
		/** Run the page callback as if the document load event fired. */
		addEventListener(_name: string, callback: () => void) {
			callback();
		},
	};
	new Function("document", "location", "navigator", "setTimeout", script)(
		document,
		location,
		navigator,
		(callback: () => void) => callback(),
	);
	return { elements, automaticTargets, navigator };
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
		expect(result.elements.get("copy")?.hidden).toBe(true);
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
		const result = await runPage("#file=Sync%20Test.md", false);
		const copy = result.elements.get("copy");
		await copy?.onclick?.();
		expect(result.elements.get("uri")?.value).toBe(
			"obsidian://open?file=Sync%20Test.md",
		);
		expect(result.elements.get("status")?.textContent).toContain(
			"Copy is unavailable",
		);
	});

	it("keeps the manual link when automatic navigation is blocked", async () => {
		const result = await runPage("#file=Sync%20Test.md", true, true);
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Sync%20Test.md",
		);
		expect(result.elements.get("status")?.textContent).toContain(
			"Automatic open was blocked",
		);
	});
});
