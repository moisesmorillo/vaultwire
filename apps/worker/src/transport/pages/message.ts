/**
 * Styled page for a plain-text error that a browser navigation reaches. A client that does not
 * strictly prefer HTML keeps the plain response, byte for byte.
 * @packageDocumentation
 */
import { type IconName, iconSvg, type LocaleId } from "@vaultwire/ui";
import { prefersHtml } from "@worker/transport/pages/accept";
import { pageHeaders } from "@worker/transport/pages/headers";
import { escapeHtml } from "@worker/transport/pages/html";
import {
	PREFERENCE_VARY,
	readPagePreferences,
} from "@worker/transport/pages/preferences";
import { renderPage } from "@worker/transport/pages/shell";
import {
	type PageTextKey,
	pageText,
	pageTextPlain,
} from "@worker/transport/pages/texts";

/** Display texts of one known plain error body. */
interface KnownMessage {
	/** Catalog text of the error. Its English value equals the plain body. */
	message: PageTextKey;
	/** Catalog text that says what to do next. */
	hint: PageTextKey;
}

/**
 * Known plain error bodies of the consent flow and of the entry, by exact body text. The key
 * is the wire text of the response. It is an identifier: do not translate or reword it here.
 */
export const KNOWN_MESSAGES: Readonly<Record<string, KnownMessage>> = {
	Unauthorized: { message: "msgUnauthorized", hint: "hintSignIn" },
	"OAuth is not configured": {
		message: "msgOauthNotConfigured",
		hint: "hintOauthSettings",
	},
	"Vault object name is not configured": {
		message: "msgVaultNameMissing",
		hint: "hintVaultName",
	},
	"Invalid authorization request": {
		message: "msgInvalidAuthorization",
		hint: "hintStartAgain",
	},
	"Invalid consent decision": {
		message: "msgInvalidDecision",
		hint: "hintStartAgain",
	},
	"Invalid consent scopes": {
		message: "msgInvalidScopes",
		hint: "hintStartAgain",
	},
	"Invalid or expired consent": {
		message: "msgExpiredConsent",
		hint: "hintExpired",
	},
	"Invalid consent": { message: "msgInvalidConsent", hint: "hintStartAgain" },
	"404 Not Found": { message: "msgRouteNotFound", hint: "hintAddress" },
	"Not found": { message: "msgNotFound", hint: "hintAddress" },
	"Internal Server Error": { message: "msgInternalError", hint: "hintLater" },
};

/** Plain body of a refused memory binding. The group is the reason identifier of the Vault. */
const BINDING_REFUSED = /^Memory binding refused: ([a-z_]{1,64})$/;

/**
 * Longest plain body, in bytes, that the wrapper reads. Each known body is shorter. A longer
 * body is not known, so the wrapper stops and passes the response through.
 */
const MESSAGE_LIMIT = 300;

/** Values of one message page. */
export interface MessagePageView {
	/** Language of the page texts. */
	locale: LocaleId;
	/** Identifier of a registered theme, or null for the system color scheme. */
	theme: string | null;
	/** HTTP status of the response. */
	status: number;
	/** Plain body of the error. The page escapes it. */
	text: string;
}

/**
 * Render the page of one error. A known body shows its catalog text and a next step. A body
 * that the catalog does not know shows as it is, with a general next step. The page says
 * what happened, what to do next and the HTTP status.
 */
export function renderMessagePage(view: MessagePageView): string {
	const { locale } = view;
	// An own-key check: a body such as `constructor` must not match `Object.prototype`.
	const known = Object.hasOwn(KNOWN_MESSAGES, view.text)
		? KNOWN_MESSAGES[view.text]
		: undefined;
	const reason = BINDING_REFUSED.exec(view.text)?.[1];
	const message = known
		? pageTextPlain(locale, known.message)
		: reason === undefined
			? view.text
			: pageTextPlain(locale, "msgBindingRefused", { reason });
	const hint: PageTextKey =
		known?.hint ?? (reason === undefined ? "hintGeneric" : "hintBinding");
	const icon: IconName = view.status === 401 ? "key" : "alert";
	return renderPage({
		locale,
		theme: view.theme,
		title: pageTextPlain(locale, "messageTitle", { message }),
		card: `<div class="vw-result"><div class="vw-tile ${view.status >= 500 ? "vw-tile--danger" : "vw-tile--warning"}" aria-hidden="true">${iconSvg(icon)}</div><h1>${escapeHtml(message)}</h1><p>${pageText(locale, hint)}</p><p class="vw-mono">${pageText(locale, "messageStatus", { status: view.status })}</p></div>`,
	});
}

/**
 * Join two `Vary` values without a second copy of a header name. Names compare without
 * regard to case. The names of `current` come first, as the plain response wrote them. A
 * `*` in `current` already covers each header, so it stays alone.
 */
function mergeVary(current: string | null, added: string): string {
	const names: string[] = [];
	for (const name of `${current ?? ""},${added}`.split(",")) {
		const trimmed = name.trim();
		if (trimmed === "*") return "*";
		if (
			trimmed &&
			!names.some((known) => known.toLowerCase() === trimmed.toLowerCase())
		)
			names.push(trimmed);
	}
	return names.join(", ");
}

/**
 * Tell if a `Content-Type` value has the media type `text/plain`, with or without
 * parameters. A longer type name such as `text/plainx` is a different type.
 */
function isPlainText(contentType: string | null): boolean {
	return (
		(contentType ?? "").split(";", 1)[0]?.trim().toLowerCase() === "text/plain"
	);
}

/** Tell if the wrapper has a page for the plain body `text`: a known body or a known refusal. */
function isKnownMessage(text: string): boolean {
	return Object.hasOwn(KNOWN_MESSAGES, text) || BINDING_REFUSED.test(text);
}

/**
 * Read the body of `response` as text when it has at most {@link MESSAGE_LIMIT} bytes.
 * Returns null for a longer body, a body without bytes, or bytes that are not UTF-8. The
 * function reads a copy and stops at the limit, so `response` keeps its complete body.
 */
async function readShortBody(response: Response): Promise<string | null> {
	const declared = Number(response.headers.get("content-length") ?? "0");
	if (declared > MESSAGE_LIMIT || response.body === null) return null;
	const reader = response.clone().body?.getReader();
	if (!reader) return null;
	const bytes = new Uint8Array(MESSAGE_LIMIT);
	let length = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (length + value.byteLength > MESSAGE_LIMIT) {
			await reader.cancel();
			return null;
		}
		bytes.set(value, length);
		length += value.byteLength;
	}
	if (length === 0) return null;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(
			bytes.subarray(0, length),
		);
	} catch {
		return null;
	}
}

/**
 * Give a browser navigation a styled page in place of a plain-text error.
 *
 * A response is negotiable when the method is GET or POST, the status is 400 through 599 and
 * the media type is exactly `text/plain`. Each other response returns as the same object.
 *
 * A negotiable response always gets `Accept` in its `Vary` header, so a shared cache does not
 * give the plain body to a browser or the page to a tool. The function makes the page only
 * when the `Accept` header strictly prefers HTML to plain text and to JSON, and the body is a
 * known message or a known refusal reason. In each other case the client gets the original
 * status, headers and body bytes. The function reads at most 300 bytes to decide.
 *
 * The page keeps the status and each header of the plain response, replaces the content type,
 * and adds the page security headers, `no-store` and its `Vary` names. It shows the same
 * message, in the language of the request.
 */
export async function withMessagePage(
	request: Request,
	response: Response,
): Promise<Response> {
	if (
		(request.method !== "GET" && request.method !== "POST") ||
		response.status < 400 ||
		response.status > 599 ||
		!isPlainText(response.headers.get("content-type"))
	)
		return response;
	const headers = new Headers(response.headers);
	headers.set("vary", mergeVary(headers.get("vary"), "Accept"));
	const text = prefersHtml(request.headers.get("accept"))
		? await readShortBody(response)
		: null;
	if (text === null || !isKnownMessage(text))
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	await response.body?.cancel();
	headers.delete("content-length");
	const vary = mergeVary(headers.get("vary"), PREFERENCE_VARY);
	for (const [name, value] of Object.entries(
		pageHeaders({ cache: "no-store", images: true, vary }),
	))
		headers.set(name, value);
	return new Response(
		renderMessagePage({
			...readPagePreferences(request.headers),
			status: response.status,
			text,
		}),
		{ status: response.status, headers },
	);
}
