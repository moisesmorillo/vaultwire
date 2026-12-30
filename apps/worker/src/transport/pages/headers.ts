/**
 * Security headers of the server-rendered pages: a strict Content Security Policy, no MIME
 * sniffing, a referrer policy and frame denial.
 * @packageDocumentation
 */
import { pageStyleSource } from "@worker/transport/pages/style";

/** What one page needs from its policy and its cache. */
export interface PageHeaderOptions {
	/** Value of `Cache-Control`. */
	cache: string;
	/**
	 * CSP source of the one inline script of the page, as `'sha256-<base64>'`. Without it the
	 * policy allows no script.
	 */
	scriptSource?: string;
	/** Allow images of the service origin, which the favicon links need. Default: no image. */
	images?: boolean;
	/**
	 * Where a form of the page can post. `none` is the default. `self` allows the service
	 * origin. `any` sets no `form-action` directive. Use `any` only for a form whose answer
	 * redirects to another origin: a browser applies `form-action` to that redirect too, so
	 * `self` would stop an OAuth redirect to the client.
	 */
	forms?: "none" | "self" | "any";
	/** Value of `Vary`, when the page depends on request headers. */
	vary?: string;
}

/**
 * Build the Content Security Policy of one page. `default-src 'none'` blocks each resource
 * type that the policy does not name. The only style is the shared inline sheet, by hash.
 * The policy never allows `unsafe-inline`, a remote origin, a base URL or a frame parent.
 */
export function pageCsp(
	options: Omit<PageHeaderOptions, "cache" | "vary">,
): string {
	const forms = options.forms ?? "none";
	return [
		"default-src 'none'",
		...(options.scriptSource ? [`script-src ${options.scriptSource}`] : []),
		`style-src ${pageStyleSource()}`,
		`img-src ${options.images ? "'self'" : "'none'"}`,
		"connect-src 'none'",
		"base-uri 'none'",
		...(forms === "any" ? [] : [`form-action '${forms}'`]),
		"frame-ancestors 'none'",
	].join("; ");
}

/**
 * Headers of one HTML page response, without `content-length`.
 *
 * A page with a form sends `Referrer-Policy: same-origin`. With `no-referrer` a browser sends
 * `Origin: null` on the form POST, and a handler that checks the origin would refuse it. A
 * page without a form sends `no-referrer`.
 */
export function pageHeaders(
	options: PageHeaderOptions,
): Record<string, string> {
	return {
		"content-type": "text/html; charset=utf-8",
		"content-security-policy": pageCsp(options),
		"cache-control": options.cache,
		"x-content-type-options": "nosniff",
		"x-frame-options": "DENY",
		"referrer-policy":
			(options.forms ?? "none") === "none" ? "no-referrer" : "same-origin",
		...(options.vary ? { vary: options.vary } : {}),
	};
}
