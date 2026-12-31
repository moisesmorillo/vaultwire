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
	 * redirects to another origin. See {@link pageCsp} for the reason and the other controls.
	 */
	forms?: "none" | "self" | "any";
	/** Value of `Vary`, when the page depends on request headers. */
	vary?: string;
}

/**
 * Build the Content Security Policy of one page. `default-src 'none'` blocks each resource
 * type that the policy does not name. The only style is the shared inline sheet, by hash.
 * The policy never allows `unsafe-inline`, a remote origin, a base URL or a frame parent.
 *
 * Why the consent form has no `form-action` (`forms: "any"`): the approval answers the POST
 * with a redirect to the redirect URI of the OAuth client, and a browser applies
 * `form-action` to each redirect of a form submission. A test in a browser showed two
 * results. `form-action 'self'` blocks the client callback after the POST. `'self'` plus the
 * callback origin still blocks a second redirect that the client makes to another origin.
 * No fixed list is correct for each client, so the directive is absent on that one page.
 *
 * Controls that stay on that page in place of the directive: it runs no script and the policy
 * allows none, so no script can change the form target. The page escapes each value of the
 * request, so a value cannot add a form or a `formaction` attribute. `base-uri 'none'` stops
 * a change of the base of the relative action. `frame-ancestors 'none'` and
 * `X-Frame-Options: DENY` stop a frame around the form. The action is a constant path of the
 * service.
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
