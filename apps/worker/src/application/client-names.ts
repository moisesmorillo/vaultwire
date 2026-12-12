import { DEVICE_CALLBACK_URI } from "@vaultwire/protocol";

/** Maximum stored client name length in UTF-16 code units, matching the owner schema. */
const MAX_CLIENT_NAME_LENGTH = 80;

/** Name stored when a client gives no usable name and matches no brand. */
const DEFAULT_CLIENT_NAME = "OAuth client";

/** Separator between a brand or name and its platform or device suffix. */
const NAME_SEPARATOR = " · ";

/** Display name of the Vaultwire Obsidian plugin, the client of `DEVICE_CALLBACK_URI`. */
const PLUGIN_BRAND = "Obsidian";

/**
 * One web connector brand, matched only by an exact registered redirect URI.
 *
 * `host` is the exact URL host (a port makes it differ). `path` matches the exact path, or
 * `pathPrefix` matches a path that starts with it. Web connectors are account-wide, so the
 * brand gets no platform suffix.
 */
interface WebBrandRule {
	/** Display name stored for the client. */
	brand: string;
	/** Exact `URL.host` of an `https:` redirect URI. */
	host: string;
	/** Exact `URL.pathname`, when set. */
	path?: string;
	/** Prefix that `URL.pathname` must have, when set. */
	pathPrefix?: string;
}

/**
 * Web connector redirect URIs from public evidence (sources in Backlog task OAB-85).
 *
 * A client counts as web only when every registered redirect URI matches a rule of the
 * same brand.
 */
const WEB_BRAND_RULES: readonly WebBrandRule[] = [
	{ brand: "Claude", host: "claude.ai", path: "/api/mcp/auth_callback" },
	{ brand: "Claude", host: "claude.com", path: "/api/mcp/auth_callback" },
	{
		brand: "ChatGPT",
		host: "chatgpt.com",
		path: "/connector_platform_oauth_redirect",
	},
	{ brand: "ChatGPT", host: "chatgpt.com", pathPrefix: "/connector/oauth/" },
	{
		brand: "Microsoft Copilot Studio",
		host: "global.consent.azure-apim.net",
		pathPrefix: "/redirect/",
	},
];

/**
 * One local client brand, matched by normalized `client_name` or a redirect URI prefix.
 *
 * `name` runs against the lowercased name with collapsed whitespace. `redirectPrefix`
 * matches when any registered redirect URI starts with it.
 */
interface LocalBrandRule {
	/** Display name stored before the platform suffix. */
	brand: string;
	/** Pattern for the normalized client name. */
	name: RegExp;
	/** Redirect URI prefix that identifies the brand, when set. */
	redirectPrefix?: string;
}

/**
 * Local client brands in match order. Generic names such as `mcp client` match none and
 * stay unknown.
 */
const LOCAL_BRAND_RULES: readonly LocalBrandRule[] = [
	{ brand: "Claude Code", name: /^claude code(\s*\(.*\))?$/ },
	{ brand: "Claude Desktop", name: /^claude desktop(\s*\(.*\))?$/ },
	{ brand: "Codex", name: /^codex$/ },
	{
		brand: "Cursor",
		name: /^cursor(\s*\(.*\))?$/,
		redirectPrefix: "cursor://anysphere.cursor-mcp/",
	},
	{
		brand: "VS Code",
		name: /^(visual studio code( - insiders)?|code - oss)$/,
	},
	{ brand: "Gemini CLI", name: /^gemini cli/ },
	{ brand: "Zed", name: /^zed$/ },
	{ brand: "goose", name: /^goose$/ },
	{ brand: "MCP Inspector", name: /^mcp inspector$/ },
	{ brand: "Cline", name: /^cline$/ },
	{ brand: "Continue", name: /^continue( dev, inc)?$/ },
	{ brand: "opencode", name: /^opencode$/ },
	{ brand: "Windsurf", name: /^windsurf/ },
];

/** Display platform names that a consent browser can report. */
type ClientPlatform =
	| "macOS"
	| "iOS"
	| "iPadOS"
	| "Android"
	| "Windows"
	| "Linux"
	| "ChromeOS";

/** Raw platform signals of the owner's consent browser; `null` means absent. */
export interface ClientPlatformHints {
	/** Raw `Sec-CH-UA-Platform` header value, usually quoted. */
	secChUaPlatform: string | null;
	/** Raw `User-Agent` header value. */
	userAgent: string | null;
}

/** Registered client facts and consent browser signals that name one client. */
export interface ClientNameSignals {
	/** Redirect URIs from the provider's client registration, not from the request. */
	redirectUris: readonly string[];
	/** Self-asserted registered `client_name`, untrusted. */
	clientName: string | undefined;
	/** Platform signals of the browser that approves consent. */
	platform: ClientPlatformHints;
}

/**
 * Make an untrusted name safe to store.
 *
 * The function removes control characters, collapses whitespace, and trims. It keeps at
 * most `maxLength` UTF-16 code units and never splits a surrogate pair.
 *
 * Returns an empty string for a missing or blank name. HTML escaping stays at render.
 */
export function sanitizeClientName(
	value: string | undefined,
	maxLength = MAX_CLIENT_NAME_LENGTH,
): string {
	if (value === undefined) return "";
	const collapsed = value
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
	return truncate(collapsed, maxLength);
}

/** Cut `value` to `maxLength` code units, drop a trailing lone high surrogate, and trim. */
function truncate(value: string, maxLength: number): string {
	if (value.length <= maxLength) return value;
	let cut = value.slice(0, Math.max(0, maxLength));
	const last = cut.charCodeAt(cut.length - 1);
	if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
	return cut.trimEnd();
}

/**
 * Map the consent browser's platform signals to a display platform.
 *
 * `Sec-CH-UA-Platform` wins when it names a known platform. Otherwise the User-Agent is
 * read. Returns `null` when neither signal names a known platform.
 */
export function parseClientPlatform(
	hints: ClientPlatformHints,
): ClientPlatform | null {
	return (
		platformFromHint(hints.secChUaPlatform) ??
		platformFromUserAgent(hints.userAgent)
	);
}

/** Read a quoted `Sec-CH-UA-Platform` value; unknown values give `null`. */
function platformFromHint(value: string | null): ClientPlatform | null {
	if (!value) return null;
	const normalized = value.trim().replace(/^"|"$/g, "").toLowerCase();
	switch (normalized) {
		case "macos":
			return "macOS";
		case "ios":
			return "iOS";
		case "ipados":
			return "iPadOS";
		case "android":
			return "Android";
		case "windows":
			return "Windows";
		case "linux":
			return "Linux";
		case "chrome os":
		case "chromeos":
			return "ChromeOS";
		default:
			return null;
	}
}

/**
 * Read the platform from a User-Agent.
 *
 * The function tests mobile and ChromeOS tokens first. `Android` agents also contain
 * `Linux`, and iOS agents also contain `Mac OS X`.
 */
function platformFromUserAgent(value: string | null): ClientPlatform | null {
	if (!value) return null;
	if (/\biPad\b/.test(value)) return "iPadOS";
	if (/\b(iPhone|iPod)\b/.test(value)) return "iOS";
	if (/\bAndroid\b/.test(value)) return "Android";
	if (/\bCrOS\b/.test(value)) return "ChromeOS";
	if (/\bWindows\b/.test(value)) return "Windows";
	if (/\b(Macintosh|Mac OS X)\b/.test(value)) return "macOS";
	if (/\bLinux\b/.test(value)) return "Linux";
	return null;
}

/** Return the web brand of one redirect URI, or `null` when no rule matches it exactly. */
function webBrandOf(uri: string): string | null {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return null;
	}
	if (url.protocol !== "https:") return null;
	const rule = WEB_BRAND_RULES.find(
		(candidate) =>
			candidate.host === url.host &&
			(candidate.path === undefined || candidate.path === url.pathname) &&
			(candidate.pathPrefix === undefined ||
				url.pathname.startsWith(candidate.pathPrefix)),
	);
	return rule?.brand ?? null;
}

/** True for a loopback `http:`/`https:` redirect or any custom-scheme redirect. */
function isLocalRedirect(uri: string): boolean {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return true;
	return (
		url.hostname === "localhost" ||
		url.hostname === "[::1]" ||
		/^127(\.\d{1,3}){3}$/.test(url.hostname)
	);
}

/** True when a name equals a web brand, so it cannot claim that brand without its redirect. */
function claimsWebBrand(name: string): boolean {
	const lowered = name.toLowerCase();
	return WEB_BRAND_RULES.some((rule) => rule.brand.toLowerCase() === lowered);
}

/** Join a base name and optional suffix, shortening only the base to fit the bound. */
function withSuffix(base: string, suffix: string | null): string {
	if (!suffix) return truncate(base, MAX_CLIENT_NAME_LENGTH);
	const tail = `${NAME_SEPARATOR}${suffix}`;
	return `${truncate(base, MAX_CLIENT_NAME_LENGTH - tail.length)}${tail}`;
}

/** Join a fixed prefix and a name, shortening only the name to fit the bound. */
function withPrefix(prefix: string, name: string): string {
	const head = `${prefix}${NAME_SEPARATOR}`;
	return `${head}${truncate(name, MAX_CLIENT_NAME_LENGTH - head.length)}`;
}

/**
 * Derive the stored display name for a client at owner consent.
 *
 * Order: the Vaultwire plugin callback gives `Obsidian · <device name>`. A registration
 * whose every redirect URI matches one web brand gives that brand alone. A local
 * registration (any loopback or custom-scheme redirect) gives a known local brand or the
 * sanitized name. It adds ` · <platform>` when the browser reports a known platform.
 * Any other client keeps its sanitized name. A missing name, or a name equal to a web brand without its redirect,
 * becomes `OAuth client`. The result has no control characters and at most 80 code units.
 */
export function deriveClientName(signals: ClientNameSignals): string {
	const sanitized = sanitizeClientName(signals.clientName);
	if (signals.redirectUris.includes(DEVICE_CALLBACK_URI))
		return sanitized ? withPrefix(PLUGIN_BRAND, sanitized) : PLUGIN_BRAND;
	const webBrands = signals.redirectUris.map(webBrandOf);
	const firstWebBrand = webBrands[0];
	if (firstWebBrand && webBrands.every((brand) => brand === firstWebBrand))
		return firstWebBrand;
	const usable =
		sanitized && !claimsWebBrand(sanitized) ? sanitized : DEFAULT_CLIENT_NAME;
	if (!signals.redirectUris.some(isLocalRedirect)) return usable;
	const normalized = sanitized.toLowerCase();
	const localBrand = LOCAL_BRAND_RULES.find(
		(rule) =>
			rule.name.test(normalized) ||
			(rule.redirectPrefix !== undefined &&
				signals.redirectUris.some((uri) =>
					uri.startsWith(rule.redirectPrefix ?? ""),
				)),
	);
	return withSuffix(
		localBrand?.brand ?? usable,
		parseClientPlatform(signals.platform),
	);
}
