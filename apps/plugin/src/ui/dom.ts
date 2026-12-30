/**
 * Small DOM builders for the settings tab and the status panel. Each text goes into the page as
 * a text node. No function here reads or writes markup.
 * @packageDocumentation
 */
import { ICON_PATHS, type IconName } from "@vaultwire/ui";

/**
 * Class of the element that holds the plugin interface. Each rule of the shipped stylesheet
 * starts with this class. It equals `PLUGIN_SCOPE` of the design system without the dot. The
 * value is repeated here so the script bundle does not import the stylesheet module.
 */
export const SCOPE_CLASS = "vaultwire-ui";

/** Namespace of SVG elements, for `createElementNS`. */
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** Attribute that holds the stable identity of a control across renders. See {@link restoreFocus}. */
const FOCUS_ID = "data-focus-id";

/** Creates one element with classes and, when given, one text node. */
export function createElement<Tag extends keyof HTMLElementTagNameMap>(
	tag: Tag,
	className = "",
	text?: string,
): HTMLElementTagNameMap[Tag] {
	const element = document.createElement(tag);
	if (className) element.className = className;
	if (text !== undefined) element.textContent = text;
	return element;
}

/**
 * Creates one decorative icon of the design system. It is hidden from assistive technology, so
 * the control around it needs its own text or label. The path data is a fixed package string.
 */
export function createIcon(name: IconName): SVGElement {
	const svg = document.createElementNS(SVG_NAMESPACE, "svg");
	for (const [attribute, value] of [
		["class", "vw-icon"],
		["aria-hidden", "true"],
		["viewBox", "0 0 24 24"],
		["fill", "none"],
		["stroke", "currentColor"],
		["stroke-width", "1.7"],
		["stroke-linecap", "round"],
		["stroke-linejoin", "round"],
	] as const)
		svg.setAttribute(attribute, value);
	const path = document.createElementNS(SVG_NAMESPACE, "path");
	path.setAttribute("d", ICON_PATHS[name]);
	svg.append(path);
	return svg;
}

/** Description of one action button. */
export interface ActionButtonOptions {
	/** Accessible name. It is also the visible text when `text` is absent. */
	label: string;
	/** Shorter visible text. The accessible name must contain it. */
	text?: string;
	/** Identity that survives a render, also when the label changes with the state. */
	focusId: string;
	/** Classes of the design system, for example `vw-btn vw-btn--outline`. */
	className: string;
	/** A disabled button stays visible and sends no action. */
	disabled?: boolean;
	/** Runs on each click of an enabled button. */
	onClick: () => void;
}

/**
 * Creates one labelled action. Each button has `type="button"`, so it never submits a form, an
 * `aria-label` and a focus identity.
 */
export function createActionButton(
	options: ActionButtonOptions,
): HTMLButtonElement {
	const button = createElement(
		"button",
		options.className,
		options.text ?? options.label,
	);
	button.type = "button";
	button.setAttribute("aria-label", options.label);
	button.setAttribute(FOCUS_ID, options.focusId);
	button.disabled = options.disabled ?? false;
	button.addEventListener("click", options.onClick);
	return button;
}

/**
 * Reads the focus identity of the focused button inside `container`, before a render replaces
 * the container content. Returns null when the focus is elsewhere or on another kind of element.
 */
export function captureFocusId(container: HTMLElement): string | null {
	const active = document.activeElement;
	if (active?.tagName.toUpperCase() !== "BUTTON" || !container.contains(active))
		return null;
	return active?.getAttribute(FOCUS_ID) ?? null;
}

/**
 * Gives the focus back to the button with the captured identity after a render. It does nothing
 * when `focusId` is null or when the new content has no such button. The page does not scroll,
 * because a background refresh must not move what the owner reads.
 */
export function restoreFocus(
	container: HTMLElement,
	focusId: string | null,
): void {
	if (!focusId) return;
	const replacement = Array.from(container.querySelectorAll("button")).find(
		(button) => button.getAttribute(FOCUS_ID) === focusId,
	);
	replacement?.focus({ preventScroll: true });
}
