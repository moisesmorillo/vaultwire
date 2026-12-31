import { COMPONENTS_CSS } from "@ui/components/index";
import { compositeHex, contrastRatio } from "@ui/contrast";
import { listRules } from "@ui/scope";
import { CATEGORY_COLOR_COUNT } from "@ui/themes/categories";
import {
	DEFAULT_DARK_THEME_ID,
	DEFAULT_LIGHT_THEME_ID,
	findTheme,
	isThemeId,
	THEME_COLOR_ROLES,
	THEMES,
	type ThemeDefinition,
} from "@ui/themes/registry";
import {
	BASE_TOKENS_CSS,
	renderDefaultThemeCss,
	renderThemeCss,
} from "@ui/tokens.css";
import { describe, expect, it } from "vitest";

/** Smallest WCAG AA contrast for body text. */
const AA_TEXT = 4.5;
/** Smallest WCAG AA contrast for a graphic control part. */
const AA_GRAPHIC = 3;

/**
 * Matrices that give what a person without one cone type sees, on linear RGB channels: `deutan`
 * for no green cones and `protan` for no red cones. From Machado, Oliveira and Fernandes (2009),
 * at the full strength.
 */
const VISION = {
	deutan: [
		[0.367322, 0.860646, -0.227968],
		[0.280085, 0.672501, 0.047413],
		[-0.01182, 0.04294, 0.968881],
	],
	protan: [
		[0.152286, 1.052583, -0.204868],
		[0.114503, 0.786281, 0.099216],
		[-0.003882, -0.048116, 1.051998],
	],
} as const;

/** Smallest distance of {@link seenDistance} between two category colors of one theme. */
const SEEN_APART = 15;

/**
 * Give a `#rrggbb` color as CIE L*a*b* coordinates, as a person with the vision of `matrix`
 * sees it. The white point is D65.
 */
function seenLab(
	hex: string,
	matrix: (typeof VISION)[keyof typeof VISION],
): [number, number, number] {
	const linear = [1, 3, 5].map((start) => {
		const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
		return channel <= 0.04045
			? channel / 12.92
			: ((channel + 0.055) / 1.055) ** 2.4;
	});
	const [r, g, b] = matrix.map((row) =>
		Math.min(
			1,
			Math.max(
				0,
				row.reduce(
					(sum, weight, index) => sum + weight * (linear[index] ?? 0),
					0,
				),
			),
		),
	) as [number, number, number];
	/** The step of the L*a*b* formula for one coordinate. */
	const step = (value: number) =>
		value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116;
	const x = step((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
	const y = step(0.2126 * r + 0.7152 * g + 0.0722 * b);
	const z = step((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
	return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/**
 * Distance of two `#rrggbb` colors for a person with the vision of `matrix`: the CIE76 color
 * difference of the two seen colors. About 2 is the smallest difference that a person sees.
 */
function seenDistance(
	first: string,
	second: string,
	matrix: (typeof VISION)[keyof typeof VISION],
): number {
	const a = seenLab(first, matrix);
	const b = seenLab(second, matrix);
	return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

describe("theme registry", () => {
	it("ships the six approved themes, and accepts more", () => {
		const labels = new Map(THEMES.map((theme) => [theme.id, theme.label]));
		expect([...labels]).toEqual(
			expect.arrayContaining([
				["nox", "Nox"],
				["nova", "Nova"],
				["argus", "Argus"],
				["alba", "Alba"],
				["rose-pine", "Rosé Pine"],
				["rose-pine-dawn", "Rosé Pine Dawn"],
			]),
		);
	});

	it("gives every theme each color role as a six-digit hex value", () => {
		for (const theme of THEMES) {
			expect(Object.keys(theme.colors).sort()).toEqual(
				[...THEME_COLOR_ROLES].sort(),
			);
			for (const role of THEME_COLOR_ROLES)
				expect(theme.colors[role], `${theme.id} ${role}`).toMatch(
					/^#[0-9a-f]{6}$/,
				);
			for (const swatch of theme.swatch)
				expect(swatch).toMatch(/^#[0-9a-f]{6}$/);
		}
	});

	it("gives every theme seven category colors that differ from their neighbours and from the page", () => {
		for (const theme of THEMES) {
			expect(theme.categories, theme.id).toHaveLength(CATEGORY_COLOR_COUNT);
			expect(new Set(theme.categories).size).toBe(CATEGORY_COLOR_COUNT);
			theme.categories.forEach((color, index) => {
				const name = `${theme.id} category ${index + 1}`;
				expect(color, name).toMatch(/^#[0-9a-f]{6}$/);
				// A part of a divided bar is a graphic: it must show on the page.
				expect(
					contrastRatio(color, theme.colors.bg),
					name,
				).toBeGreaterThanOrEqual(AA_GRAPHIC);
				// Two parts in a row must differ by more than their hue.
				const next = theme.categories[index + 1];
				if (next !== undefined)
					expect(contrastRatio(color, next), name).toBeGreaterThanOrEqual(
						AA_GRAPHIC,
					);
			});
		}
	});

	it("keeps each two category colors of a theme apart for a person with red-green color vision deficiency", () => {
		for (const theme of THEMES)
			for (const [vision, matrix] of Object.entries(VISION))
				theme.categories.forEach((color, index) => {
					for (const other of theme.categories.slice(index + 1))
						expect(
							seenDistance(color, other, matrix),
							`${theme.id} ${vision} ${color} ${other}`,
						).toBeGreaterThanOrEqual(SEEN_APART);
				});
	});

	it("uses unique kebab-case identifiers", () => {
		const ids = THEMES.map((theme) => theme.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of ids) expect(id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
	});

	it("names one dark and one light default that exist", () => {
		expect(findTheme(DEFAULT_DARK_THEME_ID)?.scheme).toBe("dark");
		expect(findTheme(DEFAULT_LIGHT_THEME_ID)?.scheme).toBe("light");
	});

	it("accepts only registered identifiers", () => {
		expect(isThemeId("nox")).toBe(true);
		expect(isThemeId("rose-pine-dawn")).toBe(true);
		expect(isThemeId("Nox")).toBe(false);
		expect(isThemeId('nox"]{}')).toBe(false);
		expect(isThemeId("constructor")).toBe(false);
		expect(isThemeId(undefined)).toBe(false);
		// The result is a plain boolean, so the false branch keeps the type of the value.
		const stored: string | number = Number("7");
		expect(isThemeId(stored) ? "theme" : stored.toFixed(0)).toBe("7");
		expect(findTheme("missing")).toBeUndefined();
	});
});

/** Roles that a component uses as a text color. */
const TEXT_ROLES = [
	"fg",
	"muted",
	"accent",
	"info",
	"highlight",
	"success",
	"warning",
	"danger",
] as const;
/** Roles that tint the surface behind their own text: notices and the danger button. */
const STATE_ROLES = ["success", "warning", "danger"] as const;
/** Opacity of `--vw-wash`, the foreground tint of a quiet surface. Must match the token sheet. */
const WASH_ALPHA = 0.06;
/** Opacity of `--vw-ice`, the accent tint of a glass surface. Must match the token sheet. */
const ICE_ALPHA = 0.12;
/** Largest opacity of a state tint behind text of the same state color. */
const MAX_STATE_TINT = 0.1;

/**
 * The solid colors that text lies on, by name. A glass surface is the wash on the ice on a
 * solid color. The real surface has a gradient, and this is its most tinted point.
 */
function surfacesOf(colors: ThemeDefinition["colors"]): Map<string, string> {
	/** The wash on a solid color. */
	const wash = (base: string) => compositeHex(colors.fg, base, WASH_ALPHA);
	/** The ice on a solid color. */
	const ice = (base: string) => compositeHex(colors.accent, base, ICE_ALPHA);
	return new Map([
		["bg", colors.bg],
		["panel", colors.panel],
		["wash on bg", wash(colors.bg)],
		["ice on bg", ice(colors.bg)],
		["glass on bg", wash(ice(colors.bg))],
		["glass on panel", wash(ice(colors.panel))],
	]);
}

describe("theme contrast", () => {
	it("measures the tints that the token sheet declares", () => {
		expect(BASE_TOKENS_CSS).toContain(
			`--vw-wash:color-mix(in srgb,var(--vw-fg) ${WASH_ALPHA * 100}%,transparent)`,
		);
		expect(BASE_TOKENS_CSS).toContain(
			`--vw-ice:color-mix(in srgb,var(--vw-accent) ${ICE_ALPHA * 100}%,transparent)`,
		);
	});

	it("keeps each state tint behind its own text at or below the measured limit", () => {
		const tinted = listRules(COMPONENTS_CSS).flatMap((rule) =>
			STATE_ROLES.flatMap((role) => {
				const tint = new RegExp(
					`background:color-mix\\(in srgb,var\\(--vw-${role}\\) (\\d+)%,transparent\\)`,
				).exec(rule.declarations);
				const ownText = new RegExp(`(?:^|;)color:var\\(--vw-${role}\\)`).test(
					rule.declarations,
				);
				return tint && ownText
					? [{ selector: rule.selector, percent: Number(tint[1]) }]
					: [];
			}),
		);
		expect(tinted.length).toBeGreaterThan(3);
		for (const { selector, percent } of tinted)
			expect(percent, selector).toBeLessThanOrEqual(MAX_STATE_TINT * 100);
	});

	it.each(THEMES.map((theme) => [theme.id, theme] as const))(
		"%s meets WCAG AA for text on solid, quiet, glass and tinted surfaces",
		(_id, theme) => {
			const { colors } = theme;
			for (const [name, surface] of surfacesOf(colors)) {
				for (const role of TEXT_ROLES)
					expect(
						contrastRatio(colors[role], surface),
						`${theme.id}: ${role} on ${name}`,
					).toBeGreaterThanOrEqual(AA_TEXT);
				for (const role of STATE_ROLES)
					expect(
						contrastRatio(
							colors[role],
							compositeHex(colors[role], surface, MAX_STATE_TINT),
						),
						`${theme.id}: ${role} on its tint on ${name}`,
					).toBeGreaterThanOrEqual(AA_TEXT);
			}
			// The sidebar and the hero put main and secondary text on the side color.
			for (const role of ["fg", "muted"] as const)
				expect(
					contrastRatio(colors[role], colors.side),
					`${theme.id}: ${role} on side`,
				).toBeGreaterThanOrEqual(AA_TEXT);
			// The primary button puts the background color on the text color.
			expect(contrastRatio(colors.bg, colors.fg)).toBeGreaterThanOrEqual(
				AA_TEXT,
			);
			// A checked switch puts a background-colored knob on the accent.
			expect(contrastRatio(colors.bg, colors.accent)).toBeGreaterThanOrEqual(
				AA_GRAPHIC,
			);
		},
	);
});

describe("theme CSS", () => {
	it("writes every color token and the color scheme of a theme", () => {
		for (const theme of THEMES) {
			const css = renderThemeCss(theme, `[data-vw-theme="${theme.id}"]`);
			expect(css.startsWith(`[data-vw-theme="${theme.id}"]{`)).toBe(true);
			for (const role of THEME_COLOR_ROLES)
				expect(css).toContain(`--vw-${role}:${theme.colors[role]}`);
			expect(css).toContain(`color-scheme:${theme.scheme}`);
			theme.categories.forEach((color, index) => {
				expect(css).toContain(`--vw-category-${index + 1}:${color}`);
			});
		}
	});

	it("selects the default pair from the system color scheme", () => {
		const css = renderDefaultThemeCss(":root");
		const dark = findTheme(DEFAULT_DARK_THEME_ID);
		const light = findTheme(DEFAULT_LIGHT_THEME_ID);
		expect(css).toContain(`:root{--vw-bg:${dark?.colors.bg}`);
		expect(css).toContain(
			`@media (prefers-color-scheme: light){:root:not([data-vw-theme]){--vw-bg:${light?.colors.bg}`,
		);
	});
});

/** Opacity of `--vw-edge`, the border of a form control. Must match the token sheet. */
const EDGE_ALPHA = 0.72;

describe("form control border", () => {
	it("measures the edge that the token sheet declares", () => {
		expect(BASE_TOKENS_CSS).toContain(
			`--vw-edge:color-mix(in srgb,var(--vw-muted) ${EDGE_ALPHA * 100}%,transparent)`,
		);
	});

	it.each(THEMES.map((theme) => [theme.id, theme] as const))(
		"has a contrast of 3 or more with the surface around it in %s",
		(_id, theme) => {
			for (const surface of [theme.colors.bg, theme.colors.panel]) {
				const edge = compositeHex(theme.colors.muted, surface, EDGE_ALPHA);
				expect(contrastRatio(edge, surface), surface).toBeGreaterThanOrEqual(3);
			}
		},
	);
});
