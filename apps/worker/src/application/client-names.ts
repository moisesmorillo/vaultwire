import type { ClientKind } from "@vaultwire/protocol";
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
 * One web connector brand, matched only by a registered `https:` redirect URI.
 *
 * `host` is the exact URL host (a port makes it differ). `path` matches the exact path, or
 * `pathPrefix` matches a documented path prefix. Web connectors are account-wide, so the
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
 * A client gets a web brand only when every registered redirect URI matches a rule of the
 * same brand. Shared redirects, such as the Power Platform consent redirect, get no rule.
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
];

/**
 * One local client brand, matched by normalized `client_name`.
 *
 * `name` runs against the sanitized, lowercased name.
 */
interface LocalBrandRule {
	/** Display name stored before the platform suffix. */
	brand: string;
	/** Pattern for the normalized client name. */
	name: RegExp;
}

/**
 * Local client brands in match order. Generic names such as `mcp client` match none and
 * stay unknown.
 */
const LOCAL_BRAND_RULES: readonly LocalBrandRule[] = [
	{ brand: "Claude Code", name: /^claude code(\s*\(.*\))?$/ },
	{ brand: "Claude Desktop", name: /^claude desktop(\s*\(.*\))?$/ },
	{ brand: "Codex", name: /^codex$/ },
	{ brand: "Cursor", name: /^cursor(\s*\(.*\))?$/ },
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
 * The function applies NFKC. It replaces control characters with spaces and removes
 * format (bidi and zero-width), private-use, and unassigned code points. Then it
 * collapses whitespace and trims. It keeps at most `maxLength` UTF-16 code units and
 * never splits a surrogate pair.
 *
 * Returns an empty string for a missing or blank name. HTML escaping stays at render.
 */
export function sanitizeClientName(
	value: string | undefined,
	maxLength = MAX_CLIENT_NAME_LENGTH,
): string {
	if (value === undefined) return "";
	const collapsed = value
		.normalize("NFKC")
		.replace(/[\p{Cf}\p{Co}\p{Cn}]/gu, "")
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

/**
 * True for a loopback `http:` or `https:` redirect.
 *
 * Registration accepts no custom scheme except the Obsidian callback, so a custom scheme
 * is not local here.
 */
function isLoopbackRedirect(uri: string): boolean {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	return (
		url.hostname === "localhost" ||
		url.hostname === "[::1]" ||
		/^127(\.\d{1,3}){3}$/.test(url.hostname)
	);
}

/**
 * Latin look-alikes of common Cyrillic and Greek lowercase letters.
 *
 * `skeleton` folds them so `Сlaude` (Cyrillic `С`) compares equal to `claude`.
 */
const CONFUSABLE_LATIN: Readonly<Record<string, string>> = {
	а: "a",
	в: "b",
	е: "e",
	ё: "e",
	і: "i",
	ј: "j",
	к: "k",
	м: "m",
	н: "h",
	о: "o",
	р: "p",
	с: "c",
	ѕ: "s",
	т: "t",
	у: "y",
	х: "x",
	ԁ: "d",
	ӏ: "l",
	ԛ: "q",
	ԝ: "w",
	α: "a",
	β: "b",
	γ: "y",
	ε: "e",
	η: "n",
	ι: "l",
	κ: "k",
	ν: "v",
	ο: "o",
	ρ: "p",
	τ: "t",
	υ: "u",
	χ: "x",
	ω: "w",
	ϲ: "c",
};

/**
 * Fold a name for brand comparison.
 *
 * Before it lowercases, the function folds `I`, `1` and `|` to `l` and `0` to `o`, so
 * `CIaude` and `C1aude` compare equal to `claude`. Then it lowercases, maps Cyrillic and
 * Greek look-alikes to Latin, and keeps only letters and digits. A Greek capital iota
 * lowercases to `ι` and folds to `l`, its uppercase look-alike.
 */
function skeleton(name: string): string {
	const folded = name
		.normalize("NFKC")
		.replace(/[I1|]/g, "l")
		.replace(/0/g, "o");
	return Array.from(folded.toLowerCase())
		.map((character) => CONFUSABLE_LATIN[character] ?? character)
		.join("")
		.replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Brand skeletons that an unverified name must not equal or start with.
 *
 * The module derives them from the web brand names with the same fold as `skeleton`.
 */
const WEB_BRAND_SKELETONS: readonly string[] = [
	...new Set(WEB_BRAND_RULES.map((rule) => skeleton(rule.brand))),
];

/** A letter outside the Latin, Common and Inherited scripts. */
const NON_LATIN_LETTER =
	/(?=\p{L})[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;

/**
 * True when an unverified name can pass for a web brand.
 *
 * That is a name whose skeleton equals or starts with a web brand skeleton, or a name
 * that mixes Latin letters with a letter of any script other than Latin, Common or
 * Inherited (for example Cyrillic, Greek, Armenian or Cherokee). Some legitimate
 * mixed-script names, such as `μTorrent`, fall under this rule too.
 */
function impersonatesWebBrand(name: string): boolean {
	if (/\p{Script=Latin}/u.test(name) && NON_LATIN_LETTER.test(name))
		return true;
	const folded = skeleton(name);
	return WEB_BRAND_SKELETONS.some((brand) => folded.startsWith(brand));
}

/**
 * Redirect class of one registered URI: the plugin callback, a loopback `http:` or
 * `https:` URI, a remote `https:` URI, or anything else (plain remote `http:`, another
 * custom scheme, or an unparsable value).
 */
type RedirectClass = "plugin" | "loopback" | "remote" | "other";

/** Kind given by a registration whose every redirect has the same class. */
const KIND_BY_REDIRECT_CLASS: Readonly<
	Record<RedirectClass, ClientKind | null>
> = { plugin: "device", loopback: "agent", remote: "app", other: null };

/** Classify one registered redirect URI for the client kind. */
function redirectClassOf(uri: string): RedirectClass {
	if (uri === DEVICE_CALLBACK_URI) return "plugin";
	if (isLoopbackRedirect(uri)) return "loopback";
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return "other";
	}
	return url.protocol === "https:" ? "remote" : "other";
}

/**
 * Derive the client kind from registered redirect URIs, with the same agreement rule as
 * the name.
 *
 * Every redirect equal to the plugin callback gives `device`. Every redirect on loopback
 * gives `agent`. Every redirect on a remote `https:` origin, which includes every web
 * brand, gives `app`. No redirect, a mix of classes, or any other redirect gives `null`.
 */
export function deriveClientKind(
	redirectUris: readonly string[],
): ClientKind | null {
	const classes = new Set(redirectUris.map(redirectClassOf));
	const [only] = classes;
	if (classes.size !== 1 || only === undefined) return null;
	return KIND_BY_REDIRECT_CLASS[only];
}

/** Display name and kind that owner consent stores for one client. */
export interface ClientIdentity {
	/** Derived display name; see {@link deriveClientName}. */
	name: string;
	/** Derived kind; see {@link deriveClientKind}. `null` shows as Unknown. */
	kind: ClientKind | null;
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
 * Every rule needs all registered redirect URIs to agree. Only the Vaultwire plugin
 * callback gives `Obsidian · <device name>`. Redirects of one web brand give that brand
 * alone. Only loopback redirects give a known local brand or the sanitized name, plus
 * ` · <platform>` when the browser reports a known platform. Any other registration keeps
 * its sanitized name with no suffix. A missing name, or a name that could pass for a web
 * brand, becomes `OAuth client`. The result has no control or format characters and at
 * most 80 code units.
 */
export function deriveClientName(signals: ClientNameSignals): string {
	const sanitized = sanitizeClientName(signals.clientName);
	const uris = signals.redirectUris;
	if (uris.length > 0 && uris.every((uri) => uri === DEVICE_CALLBACK_URI))
		return sanitized ? withPrefix(PLUGIN_BRAND, sanitized) : PLUGIN_BRAND;
	const webBrands = uris.map(webBrandOf);
	const firstWebBrand = webBrands[0];
	if (firstWebBrand && webBrands.every((brand) => brand === firstWebBrand))
		return firstWebBrand;
	const usable =
		sanitized && !impersonatesWebBrand(sanitized)
			? sanitized
			: DEFAULT_CLIENT_NAME;
	if (uris.length === 0 || !uris.every(isLoopbackRedirect)) return usable;
	const normalized = sanitized.toLowerCase();
	const localBrand = LOCAL_BRAND_RULES.find((rule) =>
		rule.name.test(normalized),
	);
	return withSuffix(
		localBrand?.brand ?? usable,
		parseClientPlatform(signals.platform),
	);
}

/**
 * Derive the stored name and kind of one client at owner consent.
 *
 * Both come from the same registration facts, so a plugin name always has kind `device`,
 * a local brand kind `agent`, and a web brand kind `app`.
 */
export function deriveClientIdentity(
	signals: ClientNameSignals,
): ClientIdentity {
	return {
		name: deriveClientName(signals),
		kind: deriveClientKind(signals.redirectUris),
	};
}
