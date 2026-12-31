/**
 * Read the forms of a server-rendered page as a browser submits them. The tests of the
 * script-free pages use it to check a form contract: fields, names, values and buttons.
 * The checks have no tie to class names or to the order of attributes.
 * @packageDocumentation
 */

/** One `input`, `button` or `select` of a form, with the attributes that a submission reads. */
export interface FormControl {
	/** Lower-case element name. */
	tag: "input" | "button" | "select";
	/** Value of `type`, or null when the attribute is absent. */
	type: string | null;
	/** Value of `name`, or null when the control is not submitted by name. */
	name: string | null;
	/** Value of `value`, or null when the attribute is absent. */
	value: string | null;
	/** True when the control has the `checked` attribute. */
	checked: boolean;
	/** True when the control has the `disabled` attribute. A browser never submits it. */
	disabled: boolean;
	/** Every attribute of the start tag. A boolean attribute has the value `""`. */
	attributes: Readonly<Record<string, string>>;
}

/** One form of a page. */
export interface ParsedForm {
	/** Lower-case `method`, or `get` when the attribute is absent. */
	method: string;
	/** Value of `action`, or null when the attribute is absent. */
	action: string | null;
	/** Controls in document order. */
	controls: FormControl[];
}

/** Decode the five entities that the pages write, so a test compares plain values. */
export function decodeEntities(text: string): string {
	return text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");
}

/** Read the attributes of one start tag. Values must use double quotes, as the pages write them. */
export function parseAttributes(source: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	for (const match of source.matchAll(
		/([a-zA-Z][a-zA-Z0-9-]*)(?:="([^"]*)")?/g,
	)) {
		const name = (match[1] ?? "").toLowerCase();
		if (!(name in attributes))
			attributes[name] = decodeEntities(match[2] ?? "");
	}
	return attributes;
}

/** Attributes of a `form` start tag that the pages can write. Each other one changes a submission. */
const FORM_ATTRIBUTES = new Set(["method", "action", "class", "id"]);

/** Attributes of a control that move it to another form or change how its form submits. */
const OVERRIDE_ATTRIBUTES = [
	"form",
	"formaction",
	"formmethod",
	"formenctype",
	"formtarget",
	"formnovalidate",
];

/**
 * Throw when `html` has markup that makes the form contract of a reader false: an `inert`
 * element, a disabled `fieldset`, a form attribute that changes the submission, or a control
 * that names another form or overrides the action, the method or the encoding. A browser
 * would then submit something that the list of controls does not show.
 */
function rejectSubmissionOverrides(html: string): void {
	const body = html
		.replace(/<style\b[\s\S]*?<\/style>/g, "")
		.replace(/<script\b[\s\S]*?<\/script>/g, "");
	for (const tag of body.matchAll(/<([a-z0-9]+)\b([^>]*)>/g)) {
		const name = tag[1] ?? "";
		const attributes = parseAttributes(tag[2] ?? "");
		if ("inert" in attributes) throw new Error(`Inert element: ${name}`);
		if (name === "fieldset" && "disabled" in attributes)
			throw new Error("Disabled fieldset");
		if (name === "form") {
			const unexpected = Object.keys(attributes).filter(
				(attribute) => !FORM_ATTRIBUTES.has(attribute),
			);
			if (unexpected.length > 0)
				throw new Error(`Unexpected form attribute: ${unexpected.join(", ")}`);
		}
		const override = OVERRIDE_ATTRIBUTES.find(
			(attribute) => attribute in attributes,
		);
		if (override) throw new Error(`Submission override: ${name} ${override}`);
	}
}

/**
 * Return each form of `html` with its controls in document order. Throws when the page has
 * markup that changes a submission in a way that the controls do not show.
 */
export function parseForms(html: string): ParsedForm[] {
	rejectSubmissionOverrides(html);
	return Array.from(
		html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g),
		(form) => {
			const formAttributes = parseAttributes(form[1] ?? "");
			const controls = Array.from(
				(form[2] ?? "").matchAll(/<(input|button|select)\b([^>]*)>/g),
				(control): FormControl => {
					const attributes = parseAttributes(control[2] ?? "");
					return {
						tag: control[1] as FormControl["tag"],
						type: attributes.type ?? null,
						name: attributes.name ?? null,
						value: attributes.value ?? null,
						checked: "checked" in attributes,
						disabled: "disabled" in attributes,
						attributes,
					};
				},
			);
			return {
				method: (formAttributes.method ?? "get").toLowerCase(),
				action: formAttributes.action ?? null,
				controls,
			};
		},
	);
}

/** Return the one form of `html`. Throws when the page has no form or more than one. */
export function onlyForm(html: string): ParsedForm {
	const forms = parseForms(html);
	if (forms.length !== 1)
		throw new Error(`Expected one form, found ${forms.length}`);
	return forms[0] as ParsedForm;
}

/**
 * Name and value pairs that a browser sends for an untouched form, without the submit button.
 * They are each enabled named `input` that is not an unchecked checkbox or radio.
 */
export function defaultFields(form: ParsedForm): Array<[string, string]> {
	return form.controls
		.filter(
			(control) =>
				control.tag === "input" &&
				control.name !== null &&
				!control.disabled &&
				((control.type !== "checkbox" && control.type !== "radio") ||
					control.checked),
		)
		.map((control) => [control.name ?? "", control.value ?? ""]);
}

/**
 * Submit buttons of a form in document order, as `[name, value]`. A `button` without a `type`
 * is a submit button. The first one is the default button of the form.
 */
export function submitButtons(form: ParsedForm): Array<[string, string]> {
	return form.controls
		.filter(
			(control) =>
				control.tag === "button" &&
				(control.type === null || control.type === "submit"),
		)
		.map((control) => [control.name ?? "", control.value ?? ""]);
}

/** Text of the first element that has `attribute`, with tags removed and entities decoded. */
export function textOfElementWith(
	html: string,
	attribute: string,
): string | null {
	const match = html.match(
		new RegExp(`<([a-z0-9]+)\\b[^>]*\\s${attribute}[^>]*>([\\s\\S]*?)</\\1>`),
	);
	if (!match) return null;
	return decodeEntities((match[2] ?? "").replace(/<[^>]*>/g, "")).trim();
}

/** Attributes whose value a person reads or hears, so the value must come from a catalog. */
const VISIBLE_ATTRIBUTE =
	/^(?:aria-label|title|alt|placeholder|content|data-.+)$/;

/**
 * Each text that a person can read or hear on a page: the text nodes outside `style` and
 * `script`, the `title` element, and the values of the attributes that carry text. Each
 * result is trimmed and has its entities decoded. The `viewport` and `charset` values are
 * not text of a language, so the function leaves them out.
 */
export function visibleTexts(html: string): string[] {
	const texts: string[] = [];
	const body = html
		.replace(/<style\b[\s\S]*?<\/style>/g, "")
		.replace(/<script\b[\s\S]*?<\/script>/g, "");
	for (const tag of body.matchAll(/<([a-z0-9]+)\b([^>]*)>/g)) {
		const attributes = parseAttributes(tag[2] ?? "");
		if (tag[1] === "meta" && attributes.name === "viewport") continue;
		for (const [name, value] of Object.entries(attributes))
			if (VISIBLE_ATTRIBUTE.test(name) && value.trim())
				texts.push(value.trim());
	}
	for (const node of body.replace(/<[^>]*>/g, "\u0000").split("\u0000")) {
		const text = decodeEntities(node).trim();
		if (text) texts.push(text);
	}
	return texts;
}
