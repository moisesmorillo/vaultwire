import { env } from "cloudflare:test";
import { createHash } from "node:crypto";
import { formatObsidianUri, OBSIDIAN_OPEN_ACTION } from "@vaultwire/protocol";
import worker from "@worker/index";
import {
	decodeEntities,
	parseAttributes,
} from "@worker/test-fixtures/html-forms";
import { runPage } from "@worker/test-fixtures/open-page";
import { describe, expect, it } from "vitest";

/** Script hash that the page policy pins. Each change of the script needs a new value. */
const PINNED_SCRIPT_SOURCE =
	"'sha256-AHxh76dzAlPJXlRDXYChtmUObXLOzJMdsBtqfXn790o='";

/** Tag, attributes and text of the one element of `html` with the id `id`. */
function elementWithId(
	html: string,
	id: string,
): { tag: string; attributes: Record<string, string>; text: string } {
	const matches = Array.from(
		html.matchAll(
			new RegExp(
				`<([a-z]+)\\b([^>]*\\sid="${id}"[^>]*)>(?:([^<]*)</\\1>)?`,
				"g",
			),
		),
	);
	if (matches.length !== 1)
		throw new Error(`Expected one element with the id ${id}`);
	return {
		tag: matches[0]?.[1] ?? "",
		attributes: parseAttributes(matches[0]?.[2] ?? ""),
		text: decodeEntities(matches[0]?.[3] ?? ""),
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

	it("keeps the controls, their names and their first state", async () => {
		const response = await worker.fetch(
			new Request("https://worker.invalid/open"),
		);
		const page = await response.text();
		expect(page).toMatch(/<html lang="en">/);
		expect(page).toContain(
			"<title>Open a note in Obsidian · Vaultwire</title>",
		);
		expect(page).toContain("Vaultwire");
		expect(page).not.toContain("Owner navigation");
		expect(page).toContain("<h1>Open in Obsidian</h1>");
		expect(page).toContain("This page sends the note link to Obsidian.");
		// With an invalid link the page shows no button, so no text points to one.
		expect(page).not.toMatch(/button below|botón de abajo/);
		expect(page).toContain(
			"This page does not confirm that Obsidian opened the note.",
		);
		expect(page).not.toContain("Open note");
		expect(page).not.toContain("link above");

		// The link has no target and is out of the tab order until the script accepts one.
		const open = elementWithId(page, "open");
		expect(open.tag).toBe("a");
		expect(open.attributes.href).toBeUndefined();
		expect(open.attributes["aria-disabled"]).toBe("true");
		expect(open.attributes.tabindex).toBe("-1");
		expect(open.text).toBe("Open in Obsidian");
		// A disabled link is hard to read, so the page hides it until it has a target.
		expect(open.attributes.class?.split(" ")).toContain("vw-hide-disabled");
		expect(page).toContain(
			'.vw-hide-disabled[aria-disabled="true"]{display:none}',
		);

		const copy = elementWithId(page, "copy");
		expect(copy.tag).toBe("button");
		expect(copy.attributes.type).toBe("button");
		expect("hidden" in copy.attributes).toBe(true);
		expect("disabled" in copy.attributes).toBe(true);
		expect(copy.text).toBe("Copy link");

		// The status is a polite live region, so a screen reader says each change.
		const status = elementWithId(page, "status");
		expect(status.attributes.role).toBe("status");
		expect(status.attributes["aria-live"]).toBe("polite");
		expect(status.text).toBe("Checking the note link.");

		// The field is read-only and has a visible label.
		const uri = elementWithId(page, "uri");
		expect(uri.tag).toBe("input");
		expect("readonly" in uri.attributes).toBe(true);
		expect(page).toMatch(/<label\b[^>]*\sfor="uri"[^>]*>Note link<\/label>/);

		expect(page).not.toMatch(/\sstyle="/);
		expect(page).not.toMatch(/\son[a-z]+="/);
	});

	it("gives the script its five status texts as data of the status element", async () => {
		const response = await worker.fetch(
			new Request("https://worker.invalid/open"),
		);
		const status = elementWithId(await response.text(), "status");
		expect(status.attributes["data-invalid"]).toBe(
			"No valid note target was found. Check the link and try again.",
		);
		expect(status.attributes["data-ready"]).toBe(
			"If Obsidian is not ready, sync the note and select Open in Obsidian again.",
		);
		expect(status.attributes["data-blocked"]).toBe(
			"Automatic open was blocked. Select Open in Obsidian to try again.",
		);
		expect(status.attributes["data-copied"]).toBe(
			"Link copied. Paste it into Obsidian or select Open in Obsidian.",
		);
		expect(status.attributes["data-copy-failed"]).toBe(
			"Copy is unavailable. Select and copy the Note link.",
		);
	});

	it("shows the invalid-target text for a fragment without a target", async () => {
		const result = await runPage("");
		expect(result.elements.get("status")?.textContent).toBe(
			"No valid note target was found. Check the link and try again.",
		);
	});

	it("serves Spanish texts with the same script, so one hash covers each language", async () => {
		const english = await worker.fetch(
			new Request("https://worker.invalid/open"),
		);
		const spanish = await worker.fetch(
			new Request("https://worker.invalid/open", {
				headers: { "accept-language": "es-ES,es;q=0.9,en;q=0.8" },
			}),
		);
		const page = await spanish.text();
		expect(page).toMatch(/<html lang="es">/);
		expect(page).toContain("<h1>Abrir en Obsidian</h1>");
		expect(elementWithId(page, "copy").text).toBe("Copiar enlace");
		expect(page).not.toContain("Open in Obsidian");
		expect(page).not.toContain("Note link");
		expect(page.match(/<script>([\s\S]*?)<\/script>/)?.[1]).toBe(
			(await english.text()).match(/<script>([\s\S]*?)<\/script>/)?.[1],
		);
		expect(spanish.headers.get("content-security-policy")).toBe(
			english.headers.get("content-security-policy"),
		);
		expect(spanish.headers.get("vary")).toBe("Accept-Language, Cookie");

		const result = await runPage("#file=Sync%20Test.md", {
			headers: { cookie: "vw-locale=es" },
		});
		expect(result.elements.get("status")?.textContent).toBe(
			"Si Obsidian no está listo, sincroniza la nota y selecciona Abrir en Obsidian de nuevo.",
		);
		await result.elements.get("copy")?.onclick?.();
		expect(result.elements.get("status")?.textContent).toBe(
			"Enlace copiado. Pégalo en Obsidian o selecciona Abrir en Obsidian.",
		);
	});

	it("selects the theme from a valid vw-theme cookie only", async () => {
		const themed = await worker.fetch(
			new Request("https://worker.invalid/open", {
				headers: { cookie: "vw-theme=rose-pine-dawn" },
			}),
		);
		expect(await themed.text()).toContain(
			'<html lang="en" data-vw-theme="rose-pine-dawn">',
		);
		const forged = await worker.fetch(
			new Request("https://worker.invalid/open", {
				headers: { cookie: 'vw-theme=nox"><script>alert(1)</script>' },
			}),
		);
		const page = await forged.text();
		expect(page).toContain('<html lang="en">');
		expect(page).not.toContain("alert(1)");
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
		// The script hash is a constant of the source, so a script change needs a deliberate edit.
		expect(`'sha256-${scriptHash}'`).toBe(PINNED_SCRIPT_SOURCE);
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
		expect(policy).not.toContain("unsafe-inline");
		expect(response.headers.get("x-robots-tag")).toBe(
			"noindex, nofollow, noarchive",
		);
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("set-cookie")).toBeNull();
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
