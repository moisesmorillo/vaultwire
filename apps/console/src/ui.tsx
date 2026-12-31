/**
 * Shared parts of the console screens: icon, link, heading, sections, data states, notices and
 * dialogs. Each text is a text node, so server data never becomes markup.
 * @packageDocumentation
 */
import type { ApiFailure } from "@console/api";
import { useConsole } from "@console/context";
import { formatUtcTime } from "@console/format";
import type { Live } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { type Route, routeHref } from "@console/router";
import type { TextKey } from "@console/texts";
import { ICON_PATHS, type IconName } from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useId, useRef } from "preact/hooks";

/** One decorative line icon. The control around it needs its own text or label. */
export function Icon({ name }: { name: IconName }): JSX.Element {
	return (
		<svg
			class="vw-icon"
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d={ICON_PATHS[name]} />
		</svg>
	);
}

/** Properties of an action button. Each other property goes to the button element. */
type ButtonProps = Omit<
	JSX.IntrinsicElements["button"],
	"disabled" | "onClick"
> & {
	/** True while the action cannot run. The button stays in the focus order. */
	blocked?: boolean;
	/** Runs for a click while the button is not blocked. */
	onClick?(): void;
};

/**
 * An action button. A blocked button has `aria-disabled` and ignores a click, and it never has
 * the `disabled` attribute. A disabled element loses the focus, and the browser then moves the
 * focus to the document body, so a keyboard user loses the place after each action.
 */
export function Button(props: ButtonProps): JSX.Element {
	const { blocked, onClick, type, children, ...rest } = props;
	return (
		<button
			{...rest}
			type={type ?? "button"}
			aria-disabled={blocked ? "true" : undefined}
			onClick={(event) => {
				if (blocked) {
					// A blocked submit button must not send its form.
					event.preventDefault();
					return;
				}
				onClick?.();
			}}
		>
			{children}
		</button>
	);
}

/** Properties of a link to a console route. */
interface LinkProps {
	/** Target route. */
	route: Route;
	/** Class list of the anchor. */
	class?: string;
	/** Accessible name, for a link without text. */
	label?: string;
	/** Value of `aria-current` when the link is the current place. */
	current?: "page" | "true";
	/** Value of a `data-row` attribute, which a dialog uses to return the focus. */
	row?: string;
	/** Runs after the navigation starts. */
	onGo?: () => void;
	/** Replace the current history entry, for a move between two details of one list. */
	replace?: boolean;
	/** Mark the new history entry as details that opened from this page. See `navigate`. */
	opened?: boolean;
	children: ComponentChildren;
}

/**
 * A link to a console route. A plain click moves inside the application. A click with a
 * modifier key, and a middle click, keep the browser behavior.
 */
export function Link(props: LinkProps): JSX.Element {
	const { navigate } = useConsole();
	return (
		<a
			href={routeHref(props.route)}
			class={props.class}
			aria-label={props.label}
			aria-current={props.current}
			data-row={props.row}
			onClick={(event) => {
				if (
					event.button !== 0 ||
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.altKey
				)
					return;
				event.preventDefault();
				navigate(props.route, {
					replace: props.replace,
					opened: props.opened,
				});
				props.onGo?.();
			}}
		>
			{props.children}
		</a>
	);
}

/** Text of the data age mark beside a screen heading. */
function liveText(translator: Translator, live: Live<unknown>): string {
	const { state } = live;
	if (state.loadedAt === null) return translator.t("live.updating");
	const time = formatUtcTime(translator, state.loadedAt);
	if (state.failure?.kind === "offline")
		return translator.t("live.offline", { time });
	if (state.failure) return translator.t("live.stale", { time });
	return translator.t("live.updated", { time });
}

/** Properties of a screen heading. */
interface HeadingProps {
	/** Title of the screen. */
	title: string;
	/** One sentence below the title. */
	lead?: string;
	/** Live data of the screen, for the data age mark. */
	live?: Live<unknown>;
	/** Take the focus when the heading mounts, for a step that replaces the screen content. */
	focus?: boolean;
	/** Controls at the end of the heading row. */
	children?: ComponentChildren;
}

/**
 * Heading of a screen. After a navigation inside the application, the title takes the focus, so
 * a keyboard or screen reader user starts at the new screen.
 */
export function Heading(props: HeadingProps): JSX.Element {
	const services = useConsole();
	const translator = useTranslator();
	const title = useRef<HTMLHeadingElement>(null);
	const take = useRef(services.takeHeadingFocus);
	const forced = useRef(props.focus === true);
	useEffect(() => {
		if (take.current() || forced.current) title.current?.focus();
	}, []);
	const failure = props.live?.state.failure;
	return (
		<div class="vw-heading">
			<div class="vw-heading-copy">
				<h1 ref={title} tabIndex={-1} class="vw-focusable">
					{props.title}
				</h1>
				{props.lead ? <p class="vw-lead">{props.lead}</p> : null}
			</div>
			<div class="vw-row vw-heading-tools">
				{props.children}
				{props.live ? (
					<span
						class={`vw-live${failure?.kind === "offline" ? " is-offline" : failure ? " is-stale" : ""}`}
					>
						{liveText(translator, props.live)}
					</span>
				) : null}
			</div>
		</div>
	);
}

/** Properties of a titled section. */
interface SectionProps {
	/** Title of the section. */
	title: string;
	/** One sentence below the title. */
	note?: string;
	/** Controls at the end of the title row. */
	tools?: ComponentChildren;
	children: ComponentChildren;
}

/** A titled region of a screen. Its title names the region for assistive technology. */
export function Section(props: SectionProps): JSX.Element {
	const id = useId();
	return (
		<section aria-labelledby={id}>
			<div class="vw-section">
				<h2 id={id}>{props.title}</h2>
				{props.tools}
			</div>
			{props.note ? <p class="vw-note">{props.note}</p> : null}
			{props.children}
		</section>
	);
}

/**
 * The area around a table. A wide table scrolls inside it, so the area is a named group that
 * the keyboard can focus and scroll. It is a group and not a region: the section around it is
 * the landmark, and two landmarks with one name hide which one is which.
 */
export function TableArea(props: {
	/** Name of the table for assistive technology. */
	label: string;
	/** Draw no line above the table. */
	plain?: boolean;
	children: ComponentChildren;
}): JSX.Element {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a field set is for form controls. This group holds a table.
		<div
			role="group"
			class={`vw-table-wrap vw-focusable${props.plain ? " vw-table-wrap--plain" : ""}`}
			aria-label={props.label}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls needs the keyboard focus, or a keyboard user cannot read the hidden columns.
			tabIndex={0}
		>
			{props.children}
		</div>
	);
}

/** One fact of a fact grid. */
export interface Fact {
	/** Name of the fact. */
	label: string;
	/** Value of the fact. */
	value: ComponentChildren;
	/** Limit or source of the value. */
	note?: ComponentChildren;
}

/**
 * A grid of named facts. It is a description list, not a row of cards. The note is in the
 * description element, because a list group can hold only terms and descriptions.
 */
export function Facts(props: { label: string; facts: readonly Fact[] }) {
	return (
		<dl class="vw-stats" aria-label={props.label}>
			{props.facts.map((fact) => (
				<div class="vw-stat" key={fact.label}>
					<dt>{fact.label}</dt>
					<dd>
						{fact.value}
						{fact.note ? <small>{fact.note}</small> : null}
					</dd>
				</div>
			))}
		</dl>
	);
}

/**
 * Give the text of a failure in the current language. A refusal uses the text of its code. A
 * code without a text uses the English message of the server.
 */
export function failureText(
	translator: Translator,
	failure: ApiFailure,
): string {
	switch (failure.kind) {
		case "offline":
			return translator.t("error.offline");
		case "session":
			return translator.t("error.unauthorized");
		case "unexpected":
			return translator.t("error.unexpected");
		case "mismatch":
			return translator.t("error.mismatch");
		case "not_sent":
			return translator.t(`error.not_sent.${failure.reason}`);
		case "unknown":
			return translator.t("error.unknown");
		case "refused": {
			const key = `error.${failure.code}`;
			if (translator.has(key))
				return translator.t(key, { limit: failure.limit ?? "" });
			return failure.message || translator.t("error.unavailable");
		}
	}
}

/**
 * Reload the page. That starts the Cloudflare Access sign-in when the session ended, and it
 * gets the console of the server version after a version difference.
 */
export function reload(): void {
	location.reload();
}

/**
 * Announce why a change failed. A session failure also gives the way to sign in again. After a
 * change with an unknown result, `unverified` says if the screen still waits for current data.
 */
export function FailureNotice(props: {
	failure: ApiFailure | null;
	unverified?: boolean;
}) {
	const translator = useTranslator();
	const { failure } = props;
	if (!failure) return null;
	return (
		<div class="vw-notice vw-notice--danger" role="alert">
			<p>{failureText(translator, failure)}</p>
			{failure.kind === "unknown" ? (
				<p>
					{translator.t(
						props.unverified ? "error.unknown.wait" : "error.unknown.current",
					)}
				</p>
			) : null}
			{failure.kind === "session" || failure.kind === "mismatch" ? (
				<button type="button" class="vw-btn vw-btn--outline" onClick={reload}>
					{translator.t(RELOAD_TEXT[failure.kind])}
				</button>
			) : null}
		</div>
	);
}

/** Text of the reload button, for each failure that only a page reload recovers. */
const RELOAD_TEXT = {
	session: "state.session.reload",
	mismatch: "state.mismatch.reload",
} as const satisfies Partial<Record<ApiFailure["kind"], TextKey>>;

/** Give the reload button text of a failure, or `null` when a retry can recover it. */
function reloadText(failure: ApiFailure | null | undefined): TextKey | null {
	return failure?.kind === "session" || failure?.kind === "mismatch"
		? RELOAD_TEXT[failure.kind]
		: null;
}

/** Title and body texts of the full-screen state of a failure. */
function stateTexts(failure: ApiFailure): readonly [TextKey, TextKey] {
	if (failure.kind === "offline")
		return ["state.offline.title", "state.offline.body"];
	if (failure.kind === "session")
		return ["state.session.title", "state.session.body"];
	if (failure.kind === "mismatch")
		return ["state.mismatch.title", "state.mismatch.body"];
	if (failure.kind === "refused" && failure.code === "blob_gc_unavailable")
		return ["storage.retry.title", "storage.retry.body"];
	if (failure.kind === "refused" && failure.code === "import_suspended")
		return ["import.suspended.title", "error.import_suspended"];
	if (failure.kind === "refused" && failure.status === 403)
		return ["state.forbidden.title", "state.forbidden.body"];
	if (failure.kind === "refused" && failure.status === 404)
		return ["state.notFound.title", "state.notFound.body"];
	if (failure.kind === "refused" && failure.status === 503)
		return ["state.unavailable.title", "state.unavailable.body"];
	return ["state.error.title", "state.error.body"];
}

/** Properties of a full-screen failure state. */
interface FailureStateProps {
	/** Why the screen has no data. */
	failure: ApiFailure;
	/** Load the data again. */
	retry(): void;
	/** True while a load runs. */
	loading: boolean;
	/** A way to recover that is not a retry, below the retry button. */
	children?: ComponentChildren;
}

/** The state of a screen that has no data: what happened and how to recover. */
export function FailureState(props: FailureStateProps): JSX.Element {
	const translator = useTranslator();
	const [title, body] = stateTexts(props.failure);
	const reloads = reloadText(props.failure);
	return (
		<div class="vw-state" role="alert">
			<Icon name={props.failure.kind === "offline" ? "refresh" : "alert"} />
			<h2 class="vw-h3">{translator.t(title)}</h2>
			<p>{translator.t(body)}</p>
			<Button
				class="vw-btn vw-btn--outline"
				blocked={props.loading}
				onClick={reloads ? reload : props.retry}
			>
				{reloads
					? translator.t(reloads)
					: props.loading
						? translator.t("common.working")
						: translator.t("common.retry")}
			</Button>
			{props.children}
		</div>
	);
}

/** Placeholder lines while the first data of a screen loads. */
export function Skeleton(): JSX.Element {
	const translator = useTranslator();
	return (
		<div class="vw-loading" role="status">
			<span class="vw-sr">{translator.t("state.loading")}</span>
			<div class="vw-skeleton vw-skeleton--wide" />
			<div class="vw-skeleton" />
			<div class="vw-skeleton vw-skeleton--short" />
		</div>
	);
}

/** Properties of the data area of a screen. */
interface LoadedProps<T> {
	/** Live data of the screen. */
	live: Live<T>;
	/** Render the screen with its data. */
	children(data: T): ComponentChildren;
}

/**
 * Data area of a screen. Without data it shows the loading or the failure state. With data it
 * shows the screen, and a banner when the last load failed, so old data is never shown as new.
 */
export function Loaded<T>(props: LoadedProps<T>): JSX.Element {
	const translator = useTranslator();
	const { state, refresh } = props.live;
	if (state.data === null) {
		if (!state.failure) return <Skeleton />;
		return (
			<FailureState
				failure={state.failure}
				retry={() => void refresh()}
				loading={state.loading}
			/>
		);
	}
	const reloads = reloadText(state.failure);
	return (
		<>
			{state.failure ? (
				<div class="vw-banner" role="status">
					<Icon name="alert" />
					<span class="vw-wrap">
						{translator.t(stateTexts(state.failure)[0])}.{" "}
						{liveText(translator, props.live)}
					</span>
					<Button
						class="vw-btn vw-btn--outline vw-push"
						blocked={state.loading}
						onClick={reloads ? reload : () => void refresh()}
					>
						{translator.t(reloads ?? "common.retry")}
					</Button>
				</div>
			) : null}
			{props.children(state.data)}
		</>
	);
}

/** Properties of a modal dialog. */
interface DialogProps {
	/** Title of the dialog. It names the dialog for assistive technology. */
	title: string;
	/**
	 * Content of the title element, for a title that needs markup, such as a path with text runs.
	 * Its text must say the same as `title`. Without it, the element shows `title`.
	 */
	name?: ComponentChildren;
	/** Runs when the owner closes the dialog with its button or with Escape. */
	onClose(): void;
	/** Use the wide form, for a dialog that holds a table. */
	wide?: boolean;
	/**
	 * Find the element that gets the focus after the dialog leaves. Without it, the element that
	 * had the focus when the dialog opened gets it back.
	 */
	restore?(): HTMLElement | null;
	children: ComponentChildren;
}

/**
 * A modal dialog. It opens when it mounts and keeps the focus inside. When it leaves, the focus
 * returns to the control that opened it, also in a browser that does not focus a clicked control.
 * While it is open, it shows the status message of the console, because the page behind it is
 * inert and can be under the dialog.
 */
export function Dialog(props: DialogProps): JSX.Element {
	const translator = useTranslator();
	const { status, dialogChanged } = useConsole();
	const id = useId();
	const element = useRef<HTMLDialogElement>(null);
	const restore = useRef(props.restore);
	restore.current = props.restore;
	useEffect(() => {
		const dialog = element.current;
		const opener = document.activeElement;
		if (dialog && !dialog.open) dialog.showModal();
		dialogChanged(1);
		return () => {
			dialogChanged(-1);
			if (dialog?.open) dialog.close();
			const target =
				restore.current?.() ?? (opener instanceof HTMLElement ? opener : null);
			if (target?.isConnected) target.focus();
		};
	}, [dialogChanged]);
	return (
		<dialog
			ref={element}
			class={`vw-dialog${props.wide ? " vw-dialog--wide" : ""}`}
			aria-labelledby={id}
			onCancel={(event) => {
				event.preventDefault();
				props.onClose();
			}}
		>
			<div class="vw-between">
				<h2 id={id} class="vw-h3 vw-wrap">
					{props.name ?? props.title}
				</h2>
				<button
					type="button"
					class="vw-btn vw-btn--icon"
					aria-label={translator.t("common.close")}
					onClick={props.onClose}
				>
					<Icon name="close" />
				</button>
			</div>
			{props.children}
			{/* The page behind a modal dialog is inert, so the status message shows here. */}
			<div class={status ? "vw-toast vw-toast--dialog" : "vw-sr"} role="status">
				{status}
			</div>
		</dialog>
	);
}

/** Properties of a confirmation dialog. */
interface ConfirmProps {
	/** Question of the dialog. */
	title: string;
	/** What the action does. */
	body: string;
	/** Label of the button that runs the action. */
	confirm: string;
	/** True while the action runs. */
	pending: boolean;
	/** Why the action failed. */
	failure: ApiFailure | null;
	/** Run the action. */
	onConfirm(): void;
	/** Close without the action. */
	onClose(): void;
	/** Find the element that gets the focus after the dialog leaves. */
	restore?(): HTMLElement | null;
	/** True after a change with an unknown result, while no current data proves the result. */
	unverified?: boolean;
	/**
	 * Why the confirmation is no longer valid: the facts that the owner read changed. The dialog
	 * then shows this text and has no confirm button, so the owner must read the current facts.
	 */
	invalid?: string;
}

/**
 * Ask before an action that stops access or deletes data. The effect is in plain words. The
 * confirm button sends what the owner read when the dialog opened. See `invalid`.
 */
export function ConfirmDialog(props: ConfirmProps): JSX.Element {
	const translator = useTranslator();
	const closeButton = useRef<HTMLButtonElement>(null);
	const invalid = props.invalid !== undefined;
	useEffect(() => {
		// The confirm button leaves, so the focus goes to the button that stays.
		if (invalid) closeButton.current?.focus();
	}, [invalid]);
	return (
		<Dialog title={props.title} onClose={props.onClose} restore={props.restore}>
			<p>{props.body}</p>
			<FailureNotice failure={props.failure} unverified={props.unverified} />
			{invalid ? (
				<p class="vw-notice vw-notice--warning" role="alert">
					{props.invalid}
				</p>
			) : null}
			<div class="vw-actions">
				<button
					ref={closeButton}
					type="button"
					class="vw-btn vw-btn--outline"
					onClick={props.onClose}
				>
					{translator.t(invalid ? "common.close" : "common.cancel")}
				</button>
				{invalid ? null : (
					<Button
						class="vw-btn vw-btn--danger"
						blocked={props.pending || props.unverified}
						onClick={props.onConfirm}
					>
						{props.pending ? translator.t("common.working") : props.confirm}
					</Button>
				)}
			</div>
		</Dialog>
	);
}

/** One choice of a segmented control. */
export interface Choice<Value extends string> {
	/** Value of the choice. */
	value: Value;
	/** Text of the choice. */
	label: string;
	/** Icon before the text. */
	icon?: IconName;
}

/** Properties of a segmented control. */
interface SegmentedProps<Value extends string> {
	/** Name of the control for assistive technology. */
	label: string;
	/** The choices, in order. */
	choices: readonly Choice<Value>[];
	/** Selected value. */
	value: Value;
	/** Runs with the new value. */
	onChange(value: Value): void;
	/** Hide the texts on a narrow window, where the icons stay. */
	compact?: boolean;
}

/** A small set of exclusive choices. Each choice is a toggle button with a pressed state. */
export function Segmented<Value extends string>(
	props: SegmentedProps<Value>,
): JSX.Element {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would add a second border and legend box to this compact control.
		<div
			class={`vw-segmented${props.compact ? " vw-segmented--compact" : ""}`}
			role="group"
			aria-label={props.label}
		>
			{props.choices.map((choice) => (
				<button
					key={choice.value}
					type="button"
					class="vw-btn"
					aria-pressed={choice.value === props.value}
					aria-label={props.compact ? choice.label : undefined}
					onClick={() => props.onChange(choice.value)}
				>
					{choice.icon ? <Icon name={choice.icon} /> : null}
					<span>{choice.label}</span>
				</button>
			))}
		</div>
	);
}

/** A status chip with a state color. The text carries the state, not the color alone. */
export function Chip(props: {
	tone?: "success" | "warning" | "danger" | "accent";
	children: ComponentChildren;
}): JSX.Element {
	return (
		<span class={`vw-chip${props.tone ? ` vw-chip--${props.tone}` : ""}`}>
			{props.children}
		</span>
	);
}
