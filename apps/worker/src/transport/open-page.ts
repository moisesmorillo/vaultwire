import { OBSIDIAN_OPEN_ACTION } from "@vaultwire/protocol";
import { BRAND_MARK_SVG } from "@worker/transport/owner-pages/shell";
import { BRIDGE_CARD_CSS } from "@worker/transport/owner-pages/tokens.css";

/** Validate the URL fragment in the browser and expose only the fixed Obsidian action. */
const OPEN_SCRIPT = String.raw`(() => {
	const openLink = document.getElementById("open");
	const copyButton = document.getElementById("copy");
	const uriField = document.getElementById("uri");
	const status = document.getElementById("status");
	if (!openLink || !copyButton || !uriField || !status) return;

	const PLUGIN_ACTION_ENABLED = false;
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
			status.textContent = "No valid note target was found. Check the link and try again.";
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
		status.textContent = "If Obsidian is not ready, sync the note and select Open in Obsidian again.";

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
					status.textContent = "Automatic open was blocked. Select Open in Obsidian to try again.";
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
			status.textContent = "Link copied. Paste it into Obsidian or select Open in Obsidian.";
		} catch {
			if (
				copyGeneration !== generation ||
				activeUri !== uri ||
				!ensureCurrentTarget(uri)
			)
				return;
			uriField.focus();
			uriField.select();
			status.textContent = "Copy is unavailable. Select and copy the Note link.";
		}
	});

	window.addEventListener("hashchange", updateTarget);
	updateTarget();
})();`;

/** Static page markup with no path data until the browser validates the fragment. */
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open a note in Obsidian · Vaultwire</title>
<style>${BRIDGE_CARD_CSS}</style>
</head>
<body>
<main class="bridge-card">
<div class="brand"><span class="brand-mark" aria-hidden="true">${BRAND_MARK_SVG}</span>Vaultwire</div>
<h1>Open in Obsidian</h1>
<p>If the note does not open, use the button below.</p>
<div class="bridge-actions">
<a id="open" class="button" aria-disabled="true" tabindex="-1">Open in Obsidian</a>
<button id="copy" class="button-secondary" type="button" hidden disabled>Copy link</button>
</div>
<p id="status" role="status" aria-live="polite">Checking the note link.</p>
<label class="uri-label" for="uri">Note link</label>
<input id="uri" readonly aria-label="Note link">
<p class="bridge-help">This page does not confirm that Obsidian opened the note.</p>
</main>
<script>${OPEN_SCRIPT}</script>
</body>
</html>`;

/** Security and privacy headers for the public handoff page. */
const PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"content-security-policy":
		"default-src 'none'; script-src 'sha256-AWYb0V8QbW1wEGxpPOSDb0tgNYSUHjOv+CqepCFXbOE='; style-src 'sha256-f1ARwdz9yd8o33dbLxUlnKNDhLt96GPEOasUsgPtzzg='; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"cache-control": "no-store",
	"referrer-policy": "no-referrer",
	"x-content-type-options": "nosniff",
	"x-robots-tag": "noindex, nofollow, noarchive",
};

/** Formats the production plugin action URI with one encoded, already-validated path. */
export function formatPluginActionUri(path: string): string {
	return `obsidian://${OBSIDIAN_OPEN_ACTION}?file=${encodeURIComponent(path)}`;
}

/** Serve a static page without receiving or retaining any fragment value. */
export function openPage(method: string): Response | undefined {
	if (method !== "GET" && method !== "HEAD") return undefined;
	return new Response(method === "HEAD" ? null : PAGE, {
		status: 200,
		headers: PAGE_HEADERS,
	});
}
