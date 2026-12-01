import { env } from "cloudflare:test";
import { createHash } from "node:crypto";
import { formatObsidianUri, OBSIDIAN_OPEN_ACTION } from "@vaultwire/protocol";
import worker from "@worker/index";
import { runPage } from "@worker/test-fixtures/open-page";
import { describe, expect, it } from "vitest";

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

	it("automatically sends one plugin action and keeps the native manual fallback", async () => {
		const response = await worker.fetch(
			new Request("https://worker.invalid/open"),
		);
		const page = await response.text();
		expect(page).toContain("const PLUGIN_ACTION_ENABLED = true;");
		expect(page).toContain(
			`actionUri: "obsidian://${OBSIDIAN_OPEN_ACTION}?file="`,
		);
		expect(page).toContain("openLink.href = nativeUri;");

		const result = await runPage("#file=Folder%2FCaf%C3%A9%20Note.md");
		result.runTimers();
		const actionUri = `obsidian://${OBSIDIAN_OPEN_ACTION}?file=Folder%2FCaf%C3%A9%20Note.md`;
		expect(result.automaticTargets).toEqual([actionUri]);
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Folder%2FCaf%C3%A9%20Note.md",
		);
	});

	it("dispatches the served plugin action with an encoded target and native fallback", async () => {
		const result = await runPage("#file=Folder%2FCaf%C3%A9%20Note.md");
		result.runTimers();
		const actionUri = `obsidian://${OBSIDIAN_OPEN_ACTION}?file=Folder%2FCaf%C3%A9%20Note.md`;
		const nativeUri = "obsidian://open?file=Folder%2FCaf%C3%A9%20Note.md";
		expect(result.automaticTargets).toEqual([actionUri]);
		expect(result.elements.get("open")?.href).toBe(nativeUri);
		expect(result.elements.get("uri")?.value).toBe(actionUri);
		await result.elements.get("copy")?.onclick?.();
		expect(result.writeText).toHaveBeenCalledWith(actionUri);
	});

	it("uses the shared Vaultwire brand and compact action hierarchy", async () => {
		const response = await worker.fetch(
			new Request("https://worker.invalid/open"),
		);
		const page = await response.text();
		expect(page).toContain("Vaultwire");
		expect(page).toContain("Open in Obsidian");
		expect(page).toContain("Copy link");
		expect(page).toContain("brand-mark");
		expect(page).not.toContain("Owner navigation");
		expect(page).toContain("@media(max-width:480px)");
		expect(page).toContain(":focus-visible{outline:3px solid var(--foam)");
		expect(page).toContain("min-height:44px");
		expect(page).toContain("select Open in Obsidian again.");
		expect(page).toContain(
			"Automatic open was blocked. Select Open in Obsidian to try again.",
		);
		expect(page).toContain("select Open in Obsidian.");
		expect(page).toContain("copy the Note link.");
		expect(page).not.toContain("Open note");
		expect(page).not.toContain("link above");
		expect(page).toContain(
			'<label class="uri-label" for="uri">Note link</label>',
		);
	});

	it("authorizes only the exact inline stylesheet by SHA-256", async () => {
		const response = await worker.fetch(
			new Request("https://worker.invalid/open"),
		);
		const page = await response.text();
		const style = page.match(/<style>([\s\S]*?)<\/style>/)?.[1];
		const script = page.match(/<script>([\s\S]*?)<\/script>/)?.[1];
		const policy = response.headers.get("content-security-policy") ?? "";
		const styleHash = createHash("sha256")
			.update(style ?? "")
			.digest("base64");
		const scriptHash = createHash("sha256")
			.update(script ?? "")
			.digest("base64");
		expect(policy).toBe(
			`default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'sha256-${styleHash}'; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
		);
		expect(style).toBeTruthy();
		expect(script).toBeTruthy();
	});

	it("opens a canonical nested path once and keeps the manual and copy targets", async () => {
		const result = await runPage("#file=Folder%2FCaf%C3%A9%20%2525.md");
		result.runTimers();
		const uri = `obsidian://${OBSIDIAN_OPEN_ACTION}?file=Folder%2FCaf%C3%A9%20%2525.md`;
		expect(formatObsidianUri("Folder/Café %25.md")).toBe(
			"obsidian://open?file=Folder%2FCaf%C3%A9%20%2525.md",
		);
		expect(result.automaticTargets).toEqual([uri]);
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Folder%2FCaf%C3%A9%20%2525.md",
		);
		expect(result.elements.get("copy")?.hidden).toBe(false);
		expect(result.elements.get("status")?.textContent).toBe(
			"If Obsidian is not ready, sync the note and select Open in Obsidian again.",
		);
	});

	it.each([
		["#file=%ZZ", "malformed escape"],
		["#file=Folder%252F..%252Fsecret.md", "double encoded traversal"],
		["#file=Agents%2FReport%252Efinal.md", "encoded dot marker"],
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
		expect(policy.split(";").map((directive) => directive.trim())).toContain(
			`script-src 'sha256-${expectedHash}'`,
		);
		expect(policy).toContain("default-src 'none'");
		expect(response.headers.get("x-robots-tag")).toContain("noindex");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(text).not.toContain("private.md");
	});

	it("accepts a benign percent path in an encoded bridge fragment", async () => {
		const result = await runPage("#file=Agents%2FNote%2525Percent.md");
		result.runTimers();
		expect(result.automaticTargets).toEqual([
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Agents%2FNote%2525Percent.md`,
		]);
	});

	it("copies the active plugin action when clipboard access works", async () => {
		const result = await runPage("#file=Sync%20Test.md");
		const copy = result.elements.get("copy");
		await copy?.onclick?.();
		if (!result.navigator.clipboard)
			throw new Error("Expected clipboard support");
		expect(result.navigator.clipboard.writeText).toHaveBeenCalledWith(
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Sync%20Test.md`,
		);
		expect(result.elements.get("status")?.textContent).toBe(
			"Link copied. Paste it into Obsidian or select Open in Obsidian.",
		);
	});

	it("keeps a selectable manual URI when clipboard support is missing", async () => {
		const result = await runPage("#file=Sync%20Test.md", {
			clipboardAvailable: false,
		});
		const copy = result.elements.get("copy");
		await copy?.onclick?.();
		expect(result.elements.get("uri")?.value).toBe(
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Sync%20Test.md`,
		);
		expect(result.elements.get("status")?.textContent).toBe(
			"Copy is unavailable. Select and copy the Note link.",
		);
		expect(result.elements.get("uri")?.focus).toHaveBeenCalledOnce();
		expect(result.elements.get("uri")?.select).toHaveBeenCalledOnce();
	});

	it("checks the live fragment before an old automatic handoff", async () => {
		const result = await runPage("#file=First.md");
		result.setHash("#file=Second.md");
		result.runTimers();
		expect(result.automaticTargets).not.toContain(
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=First.md`,
		);
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Second.md",
		);
		expect(result.automaticTargets).toEqual([
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
		]);
	});

	it("blocks manual activation for a stale target before hashchange delivery", async () => {
		const result = await runPage("#file=First.md");
		result.setHash("#file=Second.md");
		let prevented = false;
		await result.elements.get("open")?.onclick?.({
			/** Record cancellation of the stale anchor click. */
			preventDefault() {
				prevented = true;
			},
		});
		expect(prevented).toBe(true);
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Second.md",
		);
		expect(result.automaticTargets).toEqual([]);
	});

	it("blocks copy for a stale target before hashchange delivery", async () => {
		const result = await runPage("#file=First.md");
		result.setHash("#file=Second.md");
		await result.elements.get("copy")?.onclick?.();
		expect(result.writeText).not.toHaveBeenCalled();
		expect(result.elements.get("uri")?.value).toBe(
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
		);
	});

	it("tracks target changes and cancels navigation for an old target", async () => {
		const result = await runPage("#file=First.md");
		result.changeHash("#file=Second.md");
		expect(result.elements.get("open")?.href).toBe(
			"obsidian://open?file=Second.md",
		);
		expect(result.elements.get("uri")?.value).toBe(
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
		);
		result.runTimers();
		expect(result.automaticTargets).toEqual([
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
		]);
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
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Recovered%20Note.md`,
		);
		result.runTimers();
		expect(result.automaticTargets).toEqual([
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Recovered%20Note.md`,
		]);
	});

	it("ignores clipboard completion for a changed live fragment before its event", async () => {
		const result = await runPage("#file=First.md", {
			clipboardPending: true,
		});
		const completion = result.elements.get("copy")?.onclick?.();
		result.setHash("#file=Second.md");
		result.resolveClipboard();
		await completion;
		expect(result.elements.get("status")?.textContent).toContain(
			"If Obsidian is not ready",
		);
		expect(result.elements.get("uri")?.value).toBe(
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
		);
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
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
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
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=First.md`,
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Second.md`,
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
		expect(result.elements.get("status")?.textContent).toBe(
			"Automatic open was blocked. Select Open in Obsidian to try again.",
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
