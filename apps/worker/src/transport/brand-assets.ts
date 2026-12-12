import iconIco from "@worker/transport/assets/vaultwire-icon.ico";
import iconPng from "@worker/transport/assets/vaultwire-icon.png";

/** Public path of the 512x512 PNG icon that MCP clients and browsers can fetch. */
export const BRAND_ICON_PNG_PATH = "/favicon.png";

/** Public path of the scalable SVG icon that MCP clients and browsers can fetch. */
export const BRAND_ICON_SVG_PATH = "/favicon.svg";

/**
 * Public path of the 16, 32 and 48 px ICO for clients that fetch the domain favicon.
 * `apps/worker/tooling/generate-favicon-ico.ts` builds it from the documented PNG.
 */
export const BRAND_ICON_ICO_PATH = "/favicon.ico";

/**
 * Cache version that MCP `serverInfo.icons` appends as `?v=` to both icon URLs.
 * Bump it when the asset bytes change, so clients that cache by URL fetch the new icon.
 * The route ignores the query string, so every version serves the current bytes.
 */
export const BRAND_ICON_VERSION = "1";

/**
 * Vaultwire mark on its dark tile.
 * Must equal `docs/assets/vaultwire-icon.svg`. A tooling test checks this.
 */
const ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="128" height="128" role="img" aria-label="Vaultwire"><rect width="24" height="24" rx="4.8" fill="#26233a"/><path d="M4 12h6l2-6 4 12 2-6h2" fill="none" stroke="#ebbcba" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Headers shared by every public icon.
 * The assets hold no vault data, so shared caches may keep them for one day.
 * The response sets no cookie and does not vary by credentials.
 */
const ASSET_HEADERS = {
	"cache-control": "public, max-age=86400",
	"x-content-type-options": "nosniff",
};

/**
 * Content Security Policy for the SVG.
 * A browser that opens the SVG directly runs no script and loads nothing. Inline styles stay allowed.
 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** One public icon: immutable body bytes and the headers that describe them. */
interface BrandAsset {
	/** Exact response body bytes. Each response gets its own copy. */
	body: Uint8Array;
	/** Complete response headers, including content type and byte length. */
	headers: Record<string, string>;
}

/** Build one asset entry with a `content-length` equal to the body byte count. */
function brandAssetEntry(
	body: Uint8Array,
	headers: Record<string, string>,
): BrandAsset {
	return {
		body,
		headers: {
			...ASSET_HEADERS,
			...headers,
			"content-length": String(body.byteLength),
		},
	};
}

/** Body and headers of each public icon, keyed by its exact path. */
const BRAND_ASSETS = new Map<string, BrandAsset>([
	[
		BRAND_ICON_PNG_PATH,
		brandAssetEntry(new Uint8Array(iconPng), { "content-type": "image/png" }),
	],
	[
		BRAND_ICON_ICO_PATH,
		brandAssetEntry(new Uint8Array(iconIco), {
			"content-type": "image/x-icon",
		}),
	],
	[
		BRAND_ICON_SVG_PATH,
		brandAssetEntry(new TextEncoder().encode(ICON_SVG), {
			"content-type": "image/svg+xml; charset=utf-8",
			"content-security-policy": SVG_CSP,
		}),
	],
]);

/**
 * Serve one public brand icon without authentication.
 * The pathname must match exactly and case-sensitively. The match ignores the query string.
 * The function serves only GET and HEAD. HEAD returns the same headers, including `content-length`,
 * without a body. Returns null for every other path or method, so routing continues unchanged.
 */
export function brandAsset(method: string, pathname: string): Response | null {
	if (method !== "GET" && method !== "HEAD") return null;
	const asset = BRAND_ASSETS.get(pathname);
	if (!asset) return null;
	return new Response(method === "HEAD" ? null : asset.body.slice(), {
		status: 200,
		headers: asset.headers,
	});
}
