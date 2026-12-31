import { OBSIDIAN_OPEN_ACTION } from "@vaultwire/protocol";
import { pageHeaders } from "@worker/transport/pages/headers";
import {
	type PagePreferences,
	PREFERENCE_VARY,
	readPagePreferences,
} from "@worker/transport/pages/preferences";
import { renderPage } from "@worker/transport/pages/shell";
import { pageText, pageTextPlain } from "@worker/transport/pages/texts";

/**
 * Validate the URL fragment in the browser and expose only the fixed Obsidian action.
 *
 * The script holds no text of a language. It reads each status text from a `data-` attribute
 * of the status element, so the script and its hash are the same in each language. It writes
 * a text only as `textContent`.
 */
const OPEN_SCRIPT = String.raw`(() => {
	const openLink = document.getElementById("open");
	const copyButton = document.getElementById("copy");
	const uriField = document.getElementById("uri");
	const status = document.getElementById("status");
	if (!openLink || !copyButton || !uriField || !status) return;
	const say = (name) => {
		status.textContent = status.getAttribute("data-" + name) || "";
	};

	const PLUGIN_ACTION_ENABLED = true;
	let activeUri;
	let nativeUri;
	let generation = 0;
	let handoffTimer = null;
	const attemptedTargets = new Set();

	const clearActiveTarget = () => {
		generation += 1;
		if (handoffTimer !== null) {
			clearTimeout(handoffTimer);
			handoffTimer = null;
		}
		activeUri = null;
		nativeUri = null;
		openLink.removeAttribute("href");
		openLink.setAttribute("aria-disabled", "true");
		openLink.tabIndex = -1;
		copyButton.disabled = true;
		copyButton.hidden = true;
		uriField.value = "";
	};

	const parseTarget = (hash) => {
		const fragment = hash.startsWith("#") ? hash.slice(1) : "";
		const pairs = fragment ? fragment.split("&") : [];
		if (pairs.length !== 1 || !pairs[0].startsWith("file=")) return null;

		let path;
		try {
			path = decodeURIComponent(pairs[0].slice(5)).normalize("NFC");
		} catch {
			return null;
		}
		const encodedDanger = /%(?:2f|5c|2e)/i.test(path);
		const segments = path.split("/");
		const byteLength = new TextEncoder().encode(path).length;
		if (
			!path || path.startsWith("/") || path.includes("\\") || path.includes("#") ||
			encodedDanger || /[\p{Cc}]/u.test(path) ||
			segments.some((segment) => !segment || segment === "." || segment === "..") ||
			segments.length > 32 || byteLength > 512
		) return null;

		try {
			const encodedPath = encodeURIComponent(path);
			return {
				actionUri: "obsidian://${OBSIDIAN_OPEN_ACTION}?file=" + encodedPath,
				nativeUri: "obsidian://open?file=" + encodedPath,
			};
		} catch {
			return null;
		}
	};

	const updateTarget = () => {
		const target = parseTarget(location.hash);
		if (activeUri !== undefined && target?.nativeUri === nativeUri) return;
		clearActiveTarget();
		if (target === null) {
			say("invalid");
			return;
		}

		nativeUri = target.nativeUri;
		activeUri = PLUGIN_ACTION_ENABLED ? target.actionUri : target.nativeUri;
		openLink.href = nativeUri;
		openLink.removeAttribute("aria-disabled");
		openLink.tabIndex = 0;
		copyButton.disabled = false;
		copyButton.hidden = false;
		uriField.value = activeUri;
		say("ready");

		const scheduledGeneration = generation;
		if (attemptedTargets.has(activeUri)) return;
		handoffTimer = setTimeout(() => {
			handoffTimer = null;
			if (!ensureCurrentTarget(activeUri)) return;
			if (
				scheduledGeneration !== generation ||
				!activeUri ||
				attemptedTargets.has(activeUri)
			) return;
			attemptedTargets.add(activeUri);
			try {
				location.assign(activeUri);
			} catch {
				if (ensureCurrentTarget(activeUri)) {
					say("blocked");
				}
			}
		}, 150);
	};

	/** Refresh stale controls and report whether the expected target is live. */
	const ensureCurrentTarget = (uri) => {
		const liveTarget = parseTarget(location.hash);
		const liveUri = liveTarget
			? PLUGIN_ACTION_ENABLED
				? liveTarget.actionUri
				: liveTarget.nativeUri
			: null;
		if (liveTarget?.nativeUri !== nativeUri) updateTarget();
		return liveUri === uri && activeUri === uri;
	};

	openLink.addEventListener("click", (event) => {
		if (!activeUri || !ensureCurrentTarget(activeUri)) event.preventDefault();
	});

	copyButton.addEventListener("click", async () => {
		const uri = activeUri;
		const copyGeneration = generation;
		if (!uri || copyButton.disabled || !ensureCurrentTarget(uri)) return;
		try {
			if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
			await navigator.clipboard.writeText(uri);
			if (
				copyGeneration !== generation ||
				activeUri !== uri ||
				!ensureCurrentTarget(uri)
			)
				return;
			say("copied");
		} catch {
			if (
				copyGeneration !== generation ||
				activeUri !== uri ||
				!ensureCurrentTarget(uri)
			)
				return;
			uriField.focus();
			uriField.select();
			say("copy-failed");
		}
	});

	window.addEventListener("hashchange", updateTarget);
	updateTarget();
})();`;

/**
 * CSP source of {@link OPEN_SCRIPT}. It is a constant, so each change of the script needs a
 * deliberate new value here, in `docs/spec.md` section 4.3 and in the rollout document. A test
 * computes the hash of the served script and compares it with this value.
 */
const OPEN_SCRIPT_SOURCE =
	"'sha256-AHxh76dzAlPJXlRDXYChtmUObXLOzJMdsBtqfXn790o='";

/**
 * Render the page for one language and theme. The markup holds no path data: the script fills
 * the controls after it validates the fragment. The controls keep their IDs and first states,
 * which the script needs.
 */
function openPageHtml({ locale, theme }: PagePreferences): string {
	return renderPage({
		locale,
		theme,
		title: pageTextPlain(locale, "openTitle"),
		card: [
			`<h1>${pageText(locale, "openHeading")}</h1>`,
			`<p>${pageText(locale, "openLead")}</p>`,
			'<div class="vw-actions vw-actions--start">',
			`<a id="open" class="vw-btn vw-btn--primary vw-hide-disabled" aria-disabled="true" tabindex="-1">${pageText(locale, "openAction")}</a>`,
			`<button id="copy" class="vw-btn vw-btn--outline" type="button" hidden disabled>${pageText(locale, "openCopy")}</button>`,
			"</div>",
			`<p id="status" class="vw-notice" role="status" aria-live="polite" data-invalid="${pageText(locale, "openStatusInvalid")}" data-ready="${pageText(locale, "openStatusReady")}" data-blocked="${pageText(locale, "openStatusBlocked")}" data-copied="${pageText(locale, "openStatusCopied")}" data-copy-failed="${pageText(locale, "openStatusCopyFailed")}">${pageText(locale, "openChecking")}</p>`,
			'<div class="vw-field">',
			`<label class="vw-muted" for="uri">${pageText(locale, "openLinkLabel")}</label>`,
			'<input id="uri" class="vw-input vw-mono" readonly>',
			"</div>",
		].join("\n"),
		footnote: pageText(locale, "openHelp"),
		script: OPEN_SCRIPT,
	});
}

/**
 * Security and privacy headers for the public handoff page. The policy allows the one inline
 * script and the shared inline stylesheet by hash, and no image, connection, form or frame.
 * The page depends on the theme cookie and the language of the request, so it sends `Vary`.
 */
function openPageHeaders(): Record<string, string> {
	return {
		...pageHeaders({
			cache: "no-store",
			scriptSource: OPEN_SCRIPT_SOURCE,
			vary: PREFERENCE_VARY,
		}),
		"x-robots-tag": "noindex, nofollow, noarchive",
	};
}

/**
 * Serve the page without receiving or retaining any fragment value. Only GET and HEAD get a
 * response. The request gives only the theme cookie and the language. Returns undefined for
 * each other method, so routing continues.
 */
export function openPage(request: Request): Response | undefined {
	const { method } = request;
	if (method !== "GET" && method !== "HEAD") return undefined;
	return new Response(
		method === "HEAD"
			? null
			: openPageHtml(readPagePreferences(request.headers)),
		{ status: 200, headers: openPageHeaders() },
	);
}
