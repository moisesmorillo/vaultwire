/**
 * Monochrome line icons on a 24 by 24 grid. Each value is one SVG path that the stroke draws.
 * @packageDocumentation
 */

/** Path data of every icon, by name. */
export const ICON_PATHS = {
	home: "M3 10 12 3l9 7v10H3Z M9 20v-7h6v7",
	activity: "M2 12h5l3-9 4 18 3-9h5",
	folder: "M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V19H2Z",
	layers: "M12 2 1 8l11 6 11-6Z M2 12l10 6 10-6M2 16l10 6 10-6",
	laptop: "M3 4H21V17H3Z M1 20h22",
	tablet: "M5 2h14v20H5ZM12 19h.1",
	phone: "M6 2h12v20H6ZM12 19h.1",
	document: "M5 2h10l5 5v15H5Z M14 2v6h6M9 12h7m-7 4h5",
	sliders:
		"M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
	menu: "M3 5h18M3 12h18M3 19h18",
	key: "M14 3a6 6 0 1 1-1 11l-7 7H2v-4l7-7A6 6 0 0 1 14 3ZM16 7h.1",
	search: "M17 17l5 5M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
	close: "M5 5l14 14M19 5 5 19",
	check: "M4 12l5 5L20 6",
	next: "m9 5 7 7-7 7",
	diamond: "M12 1 23 12 12 23 1 12Z",
	spark: "M12 1Q13 11 23 12Q13 13 12 23Q11 13 1 12Q11 11 12 1Z",
	eye: "M1 12Q12 -4 23 12Q12 28 1 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
	square: "M4 4H20V20H4Z",
	theme: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 2v20M15 5v14M18 7v10",
	bars: "M2 5h20M2 12h14M2 19h18",
	rings: "M10 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M22 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
	ring: "M12 2a10 10 0 1 0 10 10M12 6a6 6 0 1 0 6 6",
	gauge: "M3 18a9 9 0 1 1 18 0M12 18l4-7",
	archive: "M2 4h20v5H2ZM4 9v11h16V9M9 13h6",
	database:
		"M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0M4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
	brain:
		"M9 4a3 3 0 0 0-3 3a3 3 0 0 0-2 5a3 3 0 0 0 2 5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3ZM15 4a3 3 0 0 1 3 3a3 3 0 0 1 2 5a3 3 0 0 1-2 5a3 3 0 0 1-6 0",
	alert: "M12 3 1 21h22ZM12 10v5M12 18h.1",
	info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6M12 7h.1",
	download: "M12 3v12m-5-5 5 5 5-5M4 20h16",
	refresh: "M20 5v5h-5M4 19v-5h5M19 10a8 8 0 0 0-14-3M5 14a8 8 0 0 0 14 3",
	pause: "M8 4v16M16 4v16",
	play: "M6 4l14 8-14 8Z",
	trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
	edit: "M4 20h4L20 8l-4-4L4 16ZM14 6l4 4",
	external: "M14 4h6v6M20 4 10 14M18 14v6H4V6h6",
	back: "m15 5-7 7 7 7",
	agent: "M12 3v3M5 6h14v13H5ZM9 11v2M15 11v2M9 16h6M2 11v4M22 11v4",
	app: "M3 4h18v16H3ZM3 9h18M6 6.5h.1M9 6.5h.1",
	devices: "M2 5h14v10H2ZM1 18h12M17 9h6v12h-6ZM20 18h.1",
	more: "M4 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M18 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
} as const;

/** Name of one icon of {@link ICON_PATHS}. */
export type IconName = keyof typeof ICON_PATHS;

/** Every icon name, for menus and tests. */
export const ICON_NAMES = Object.keys(ICON_PATHS) as IconName[];

/**
 * Markup of one decorative icon. It carries `aria-hidden`, so the control around it needs its
 * own text or label. The result holds only fixed package strings and is safe in HTML.
 */
export function iconSvg(name: IconName): string {
	return `<svg class="vw-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${ICON_PATHS[name]}"/></svg>`;
}

/**
 * Form of a client, for its icon. `phone`, `tablet` and `laptop` are forms of a device. `device`
 * is a device whose name gives no form. `unknown` is a client without a kind.
 */
export type ClientForm =
	| "phone"
	| "tablet"
	| "laptop"
	| "device"
	| "agent"
	| "app"
	| "unknown";

/** The facts of a client that select its form: the kind from the server and the name. */
export interface ClientFacts {
	/** Kind that the server derived at consent. `null` for an unknown kind. */
	readonly kind: "device" | "agent" | "app" | null;
	/** Name of the client. It can be empty. */
	readonly name: string;
}

/** Complete words of a device name that say the device is a tablet. They come first. */
const TABLET_WORDS: ReadonlySet<string> = new Set([
	"ipad",
	"tablet",
	"tableta",
]);

/**
 * Complete words of a device name that say the device is a phone. A brand or a system that
 * also has tablets, such as `galaxy` or `android`, is not a phone word.
 */
const PHONE_WORDS: ReadonlySet<string> = new Set([
	"iphone",
	"phone",
	"smartphone",
	"pixel",
	"móvil",
	"movil",
	"celular",
	"teléfono",
	"telefono",
]);

/** Complete words of a device name that say the device is a laptop or a desktop computer. */
const LAPTOP_WORDS: ReadonlySet<string> = new Set([
	"mac",
	"macbook",
	"imac",
	"macos",
	"laptop",
	"notebook",
	"desktop",
	"windows",
	"linux",
	"pc",
	"portátil",
	"portatil",
	"ordenador",
	"computer",
	"computadora",
]);

/**
 * Give the words of a name in lower case. A word is a run of letters, so a number or a mark
 * beside a word does not hide it, and a part of a longer word is not a word.
 */
function wordsOf(name: string): readonly string[] {
	return name.toLowerCase().match(/\p{L}+/gu) ?? [];
}

/**
 * Give the form of a client. The kind selects `agent` and `app`. The server has no fact for the
 * form of a device, so a complete word of the device name selects it. A name without such a
 * word gives `device`: an unsure name gets the neutral form, not a wrong one. A client without
 * a kind gives `unknown`: its name is not a device name.
 */
export function clientForm(client: ClientFacts): ClientForm {
	if (client.kind === null) return "unknown";
	if (client.kind !== "device") return client.kind;
	const words = wordsOf(client.name);
	if (words.some((word) => TABLET_WORDS.has(word))) return "tablet";
	if (words.some((word) => PHONE_WORDS.has(word))) return "phone";
	if (words.some((word) => LAPTOP_WORDS.has(word))) return "laptop";
	return "device";
}

/** Icon of each client form. */
const FORM_ICONS: Readonly<Record<ClientForm, IconName>> = {
	phone: "phone",
	tablet: "tablet",
	laptop: "laptop",
	device: "devices",
	agent: "agent",
	app: "app",
	unknown: "key",
};

/**
 * Give the icon of a client form, for a surface that shows a form without one client, such as
 * the legend of a count of clients by form.
 */
export function formIcon(form: ClientForm): IconName {
	return FORM_ICONS[form];
}

/**
 * Give the icon of a client. Each surface that draws a client uses this one function, so a
 * client has the same icon in a table, in a detail and in the device rings. See
 * {@link clientForm} for the rule.
 */
export function clientIcon(client: ClientFacts): IconName {
	return formIcon(clientForm(client));
}
