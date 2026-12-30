/**
 * WCAG 2 contrast math for theme checks. Pure functions with no platform dependency.
 * @packageDocumentation
 */

/** Convert one sRGB channel in 0..255 to its linear-light value. */
function linearChannel(value: number): number {
	const unit = value / 255;
	return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

/**
 * Relative luminance of a `#rrggbb` color, 0 for black through 1 for white.
 * Throws for any other form, so a theme with a short or named color fails its check.
 */
export function relativeLuminance(hex: string): number {
	const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
	if (!match) throw new Error(`Not a six-digit hex color: ${hex}`);
	const [red = 0, green = 0, blue = 0] = match
		.slice(1)
		.map((channel) => linearChannel(Number.parseInt(channel, 16)));
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG contrast ratio of two `#rrggbb` colors, from 1 (equal) through 21. Order does not matter. */
export function contrastRatio(first: string, second: string): number {
	const a = relativeLuminance(first);
	const b = relativeLuminance(second);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Parse `#rrggbb` into its three channels. Throws for any other form. */
function channels(hex: string): [number, number, number] {
	const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
	if (!match) throw new Error(`Not a six-digit hex color: ${hex}`);
	return [
		Number.parseInt(match[1] ?? "", 16),
		Number.parseInt(match[2] ?? "", 16),
		Number.parseInt(match[3] ?? "", 16),
	];
}

/**
 * Color that results when `top` at opacity `alpha` (0 through 1) lies on the opaque color
 * `bottom`, as `#rrggbb`. This is what `color-mix(in srgb, top N%, transparent)` gives on a
 * solid surface, so a test can measure text on a tinted surface.
 */
export function compositeHex(
	top: string,
	bottom: string,
	alpha: number,
): string {
	const over = channels(top);
	const under = channels(bottom);
	return `#${over
		.map((value, index) =>
			Math.round(value * alpha + (under[index] ?? 0) * (1 - alpha))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}
