/**
 * Document shell of the pages without a console script: one centered card on the page
 * background, with the shared inline stylesheet.
 * @packageDocumentation
 */
import type { LocaleId } from "@vaultwire/ui";
import { escapeHtml } from "@worker/transport/pages/html";
import { PAGE_CSS } from "@worker/transport/pages/style";

/** Product name. It is a proper name, so no catalog translates it. */
export const BRAND_NAME = "Vaultwire";

/** Brand mark and name of the page header. The mark is drawn by the stylesheet. */
const BRAND_HTML = `<div class="vw-brand"><i class="vw-mark" aria-hidden="true"></i>${BRAND_NAME}</div>`;

/** Content of one page. */
export interface PageShell {
	/** Language of `<html lang>`. */
	locale: LocaleId;
	/** Identifier of a registered theme, or null for the system color scheme. */
	theme: string | null;
	/** Plain text of `<title>`. The shell escapes it. */
	title: string;
	/** Trusted markup for `<head>`, such as icon links. Build it from escaped values only. */
	head?: string;
	/** Show the brand above the card. Default: true. */
	brand?: boolean;
	/** Trusted markup of the card. Build it from escaped values only. */
	card: string;
	/** Trusted markup of the line below the card. */
	footnote?: string;
	/** One constant inline script. The policy of the response must allow its hash. */
	script?: string;
}

/**
 * Render one complete HTML document. `theme` must come from the theme registry: the shell
 * writes it into an attribute after an escape, and the stylesheet matches registered
 * identifiers only. The shell writes no inline `style` attribute and no event handler, so the
 * hash policy of {@link PAGE_CSS} covers the whole page.
 */
export function renderPage(page: PageShell): string {
	const theme =
		page.theme === null ? "" : ` data-vw-theme="${escapeHtml(page.theme)}"`;
	return [
		"<!doctype html>",
		`<html lang="${page.locale}"${theme}>`,
		"<head>",
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${escapeHtml(page.title)}</title>`,
		...(page.head ? [page.head] : []),
		`<style>${PAGE_CSS}</style>`,
		"</head>",
		'<body class="vw-stage">',
		'<div class="vw-auth">',
		...(page.brand === false
			? []
			: [`<header class="vw-auth-top">${BRAND_HTML}</header>`]),
		`<main class="vw-glass vw-auth-card">${page.card}</main>`,
		...(page.footnote ? [`<p class="vw-footnote">${page.footnote}</p>`] : []),
		"</div>",
		...(page.script ? [`<script>${page.script}</script>`] : []),
		"</body>",
		"</html>",
		"",
	].join("\n");
}
