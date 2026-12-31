/**
 * Document and files of the owner console application. The document holds no data and no inline
 * script or style. Its script and its stylesheet are build outputs of `apps/console`, embedded in
 * the Worker as text modules and served at paths that carry a digest of their content.
 * @packageDocumentation
 */
import style from "@vaultwire/console/dist/console.css.txt";
import script from "@vaultwire/console/dist/console.js.txt";
import { TEXTS } from "@vaultwire/console/texts";
import { type LocaleId, translate } from "@vaultwire/ui";
import type { Env } from "@worker/env";
import { verifyOwnerAccess } from "@worker/infrastructure/auth/access";
import { BRAND_ICON_ICO_PATH } from "@worker/transport/brand-assets";
import {
	isCanonicalOwnerOrigin,
	noStoreText,
} from "@worker/transport/owner-http";
import { escapeHtml } from "@worker/transport/pages/html";
import { readPagePreferences } from "@worker/transport/pages/preferences";
import type { Context, Hono } from "hono";

/**
 * Content Security Policy of the console document. Scripts, styles and requests come from the
 * service origin only. The document cannot be framed, has no base URL and submits no form.
 */
export const OWNER_APP_POLICY =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * Cache rule of the console document. `no-transform` stops an edge feature that rewrites a
 * document, for example to hide e-mail addresses with a script that the policy would refuse.
 */
export const OWNER_APP_CACHE = "no-store, no-transform";

/** Cache rule of a file whose path carries the digest of its content. The owner alone caches it. */
const IMMUTABLE = "private, max-age=31536000, immutable";

/** One application file with its served name. */
interface OwnerAppAsset {
	/** File name after `/owner/assets/`, with the digest. */
	name: string;
	/** Media type of the file. */
	type: string;
	/** Full text of the file. */
	text: string;
}

/** The two application files. */
interface OwnerAppAssets {
	/** The application script, an ES module. */
	script: OwnerAppAsset;
	/** The application stylesheet. */
	style: OwnerAppAsset;
}

/** Give the first 16 hexadecimal characters of the SHA-256 digest of a text. */
async function digestOf(text: string): Promise<string> {
	const bytes = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
	);
	return Array.from(bytes.slice(0, 8), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

let assets: Promise<OwnerAppAssets> | undefined;

/**
 * Give the application files with their digest names. The digests are computed at the first
 * request of the isolate, because a Worker cannot run asynchronous work at module load.
 */
function readAssets(): Promise<OwnerAppAssets> {
	assets ??= Promise.all([digestOf(script), digestOf(style)]).then(
		([scriptDigest, styleDigest]) => ({
			script: {
				name: `console.${scriptDigest}.js`,
				type: "text/javascript; charset=utf-8",
				text: script,
			},
			style: {
				name: `console.${styleDigest}.css`,
				type: "text/css; charset=utf-8",
				text: style,
			},
		}),
	);
	return assets;
}

/**
 * Build the console document. `theme` and `locale` must be registered ids, because they enter
 * attributes. The document sets them on the root element, so the first paint is correct.
 */
export function renderOwnerApp(
	files: OwnerAppAssets,
	locale: LocaleId,
	theme: string | null,
): string {
	const themeAttribute = theme ? ` data-vw-theme="${theme}"` : "";
	const title = escapeHtml(translate(TEXTS, locale, "app.title"));
	const noscript = escapeHtml(translate(TEXTS, locale, "app.noscript"));
	return `<!doctype html><html lang="${locale}"${themeAttribute}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="dark light"><title>${title}</title><link rel="icon" href="${BRAND_ICON_ICO_PATH}"><link rel="stylesheet" href="/owner/assets/${files.style.name}"><script type="module" src="/owner/assets/${files.script.name}"></script></head><body><div id="app"></div><noscript><p class="vw-state">${noscript}</p></noscript></body></html>`;
}

/**
 * Check a read of the application: the owner Access session, then the canonical origin. It
 * returns the refusal, or `null` when the request can continue.
 */
async function refuseRead(
	context: Context<{ Bindings: Env }>,
): Promise<Response | null> {
	const owner = await verifyOwnerAccess(context.req.raw, context.env);
	if (!owner) return noStoreText("Unauthorized", 401);
	if (!isCanonicalOwnerOrigin(context.req.raw, context.env))
		return noStoreText("Not found", 404);
	return null;
}

/**
 * Answer one page URL with the console document, after the owner Access session and the
 * canonical origin. The document reads no vault data and starts no state.
 */
export async function serveOwnerApp(
	context: Context<{ Bindings: Env }>,
): Promise<Response> {
	const refusal = await refuseRead(context);
	if (refusal) return refusal;
	// The shared reader of the static pages: only a registered theme or language passes.
	const { locale, theme } = readPagePreferences(context.req.raw.headers);
	const html = renderOwnerApp(await readAssets(), locale, theme);
	return new Response(html, {
		headers: {
			"content-type": "text/html; charset=utf-8",
			"content-security-policy": OWNER_APP_POLICY,
			"cache-control": OWNER_APP_CACHE,
			"x-content-type-options": "nosniff",
			"x-frame-options": "DENY",
			"referrer-policy": "no-referrer",
		},
	});
}

/** The bare console root. Cloudflare Access does not cover it: its policy is for `/owner/*`. */
export const OWNER_BARE_ROOT = "/owner";

/** URL of the Overview. The bare root redirects to this fixed same-origin path. */
export const OWNER_ROOT = "/owner/";

/**
 * Send the bare root to {@link OWNER_ROOT}, with the query of the request. A request for the
 * bare root never has the Access assertion, so this answer does no Access check. It shows no
 * owner data and no document: the redirect target does the check. `Location` is the fixed path
 * and then the query, which starts with `?`, so no request input can change the host. The
 * answer has no body and is not stored.
 */
export function redirectBareOwnerRoot(
	context: Context<{ Bindings: Env }>,
): Response {
	return new Response(null, {
		status: 302,
		headers: {
			location: `${OWNER_ROOT}${new URL(context.req.url).search}`,
			"cache-control": "no-store",
		},
	});
}

/**
 * Page URLs of the console that every deployment has. They include the URLs of the retired
 * server pages, so an old link or bookmark opens the same subject in the application.
 * `/owner/measurements` is not here: its route also serves the measurement JSON. The bare
 * `/owner` is not here: see {@link redirectBareOwnerRoot}.
 */
export const OWNER_APP_PAGES = [
	OWNER_ROOT,
	"/owner/appearance",
	"/owner/profile",
	"/owner/activity",
	"/owner/clients",
	"/owner/clients/:clientId/grants",
	"/owner/exports",
	"/owner/blob-gc",
] as const;

/** Page URLs of the console that exist only with agent memory. */
export const OWNER_APP_MEMORY_PAGES = [
	"/owner/memory",
	"/owner/memory/records",
	"/owner/memory/import",
] as const;

/**
 * Register the console document at each page URL and the two application files under
 * `/owner/assets/`. Each of these routes needs the owner Access session. The bare `/owner`
 * answers `GET` and `HEAD` with a redirect to `/owner/` and needs no session. A memory page URL gives 404 when
 * `memoryEnabled` is false for the request, as the memory API does. A file path with another
 * digest gives 404, so an old document never gets a new file under an old name.
 */
export function registerOwnerAppRoutes(
	app: Hono<{ Bindings: Env }>,
	memoryEnabled: (env: Env, request: Request) => boolean,
): void {
	// Hono answers `HEAD` from the `GET` route, without a body.
	app.get(OWNER_BARE_ROOT, redirectBareOwnerRoot);
	for (const page of OWNER_APP_PAGES) app.get(page, serveOwnerApp);
	for (const page of OWNER_APP_MEMORY_PAGES)
		app.get(page, async (context) => {
			const refusal = await refuseRead(context);
			if (refusal) return refusal;
			if (!memoryEnabled(context.env, context.req.raw))
				return noStoreText("Not found", 404);
			return serveOwnerApp(context);
		});
	app.get("/owner/assets/:file", async (context) => {
		const refusal = await refuseRead(context);
		if (refusal) return refusal;
		const files = await readAssets();
		const asset = [files.script, files.style].find(
			(candidate) => candidate.name === context.req.param("file"),
		);
		if (!asset) return noStoreText("Not found", 404);
		return new Response(asset.text, {
			headers: {
				"content-type": asset.type,
				"cache-control": IMMUTABLE,
				"x-content-type-options": "nosniff",
			},
		});
	});
}
