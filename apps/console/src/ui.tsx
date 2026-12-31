/**
 * Shared parts of the console screens: icon, link, heading, sections, data states, notices,
 * dialogs, and the list pattern (row table, detail window, paging control and metrics). Each text
 * is a text node, so server data never becomes markup.
 * @packageDocumentation
 */
import type { ApiFailure } from "@console/api";
import { useConsole } from "@console/context";
import {
	formatAge,
	formatDateTime,
	formatTime,
	formatZoneMark,
	isoInstant,
} from "@console/format";
import type { Live } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { type PageSize, type Route, routeHref } from "@console/router";
import type { TextKey } from "@console/texts";
import { OWNER_PAGE_SIZES } from "@vaultwire/protocol";
import { ICON_PATHS, type IconName } from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";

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
	/**
	 * Keep the link out of the Tab order. Use it for the link of a table row that is a Tab stop
	 * itself. The link stays a link for assistive technology.
	 */
	skipTab?: boolean;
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
			tabIndex={props.skipTab ? -1 : undefined}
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

/** True while the newest input of the owner came from the keyboard, and not from a pointer. */
let keyboardInput = false;

/**
 * Follow the kind of the newest input of the owner: a key or a pointer press. A screen title
 * that a script gives the focus shows its focus ring for the keyboard only. See {@link Heading}.
 * The function that it gives stops the listeners.
 */
export function watchInput(): () => void {
	/** Record a key press. */
	const onKey = () => {
		keyboardInput = true;
	};
	/** Record a press of a mouse, a pen or a finger. */
	const onPointer = () => {
		keyboardInput = false;
	};
	document.addEventListener("keydown", onKey, true);
	document.addEventListener("pointerdown", onPointer, true);
	return () => {
		document.removeEventListener("keydown", onKey, true);
		document.removeEventListener("pointerdown", onPointer, true);
	};
}

/** Text of the data age mark beside a screen heading. */
function liveText(translator: Translator, live: Live<unknown>): string {
	const { state } = live;
	if (state.loadedAt === null) return translator.t("live.updating");
	// This is the one place of a screen that names the time zone of its times.
	const mark = formatZoneMark(state.loadedAt);
	const clock = formatTime(translator, state.loadedAt);
	const time = mark ? `${clock} ${mark}` : clock;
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
 * a keyboard or screen reader user starts at the new screen. The title is not a Tab stop. Its
 * focus ring is a `:focus-visible` rule, and a focus after a pointer press also gets the
 * `data-quiet` mark, which removes the ring: some browsers show the ring for each focus that a
 * script moves. So a pointer user never sees a ring on the title.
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
				<h1
					ref={title}
					tabIndex={-1}
					class="vw-focusable"
					onFocus={(event) =>
						event.currentTarget.toggleAttribute("data-quiet", !keyboardInput)
					}
				>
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
	/**
	 * Let a row menu or a help text of the table show past the edge of the area. The area then
	 * does not scroll, so use it only for a table whose cells wrap at each width.
	 */
	open?: boolean;
	children: ComponentChildren;
}): JSX.Element {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a field set is for form controls. This group holds a table.
		<div
			role="group"
			class={`vw-table-wrap vw-focusable${props.plain ? " vw-table-wrap--plain" : ""}${props.open ? " vw-table-wrap--open" : ""}`}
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
			// An import that stops at a limit names the limit. Each known limit has a text in plain words.
			const limited = `error.import_capacity.${failure.limit ?? ""}`;
			if (failure.code === "import_capacity" && translator.has(limited))
				return translator.t(limited);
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
	 * Use the detail form, for the detail of a list row: a wide window in the center of a desktop
	 * and the full screen of a phone, with a head that stays and a body that scrolls. A click on
	 * the backdrop closes this form.
	 */
	detail?: boolean;
	/** Icon before the title. */
	icon?: IconName;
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
 * inert and can be under the dialog. Escape closes each form. A press and a click on the
 * backdrop close the detail form only: another form asks a question, and a click beside it is not an answer.
 */
export function Dialog(props: DialogProps): JSX.Element {
	const translator = useTranslator();
	const { status, dialogChanged } = useConsole();
	const id = useId();
	const element = useRef<HTMLDialogElement>(null);
	const restore = useRef(props.restore);
	restore.current = props.restore;
	/** True while the last pointer press was on the backdrop. */
	const pressedBackdrop = useRef(false);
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
	const head = (
		<>
			<h2 id={id} class={`vw-h3 vw-wrap${props.icon ? " vw-cell-title" : ""}`}>
				{props.icon ? <Icon name={props.icon} /> : null}
				{props.icon ? (
					<span class="vw-cell-main">{props.name ?? props.title}</span>
				) : (
					(props.name ?? props.title)
				)}
			</h2>
			<button
				type="button"
				class="vw-btn vw-btn--icon"
				aria-label={translator.t("common.close")}
				onClick={props.onClose}
			>
				<Icon name="close" />
			</button>
		</>
	);
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: the click is on the backdrop, which the keyboard cannot reach. Escape closes the dialog through the cancel event.
		<dialog
			ref={element}
			class={`vw-dialog${props.wide ? " vw-dialog--wide" : ""}${props.detail ? " vw-dialog--detail" : ""}`}
			aria-labelledby={id}
			onCancel={(event) => {
				// The cancel event of a dialog inside this one must not close this one.
				if (event.target !== event.currentTarget) return;
				event.preventDefault();
				props.onClose();
			}}
			onPointerDown={(event) => {
				pressedBackdrop.current = event.target === event.currentTarget;
			}}
			onClick={(event) => {
				// The detail form has no padding, so only a click on the backdrop has the dialog
				// element as its target. A text selection that starts inside the window and ends
				// on the backdrop also gives such a click, so the press must be there too.
				const pressed = pressedBackdrop.current;
				pressedBackdrop.current = false;
				if (props.detail && pressed && event.target === event.currentTarget)
					props.onClose();
			}}
		>
			{props.detail ? (
				<>
					<div class="vw-dialog-head">{head}</div>
					<div class="vw-dialog-body">{props.children}</div>
				</>
			) : (
				<>
					<div class="vw-between">{head}</div>
					{props.children}
				</>
			)}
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
	/** More sentences below `body`, each in its own paragraph. */
	notes?: readonly string[];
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
			{props.notes?.map((note) => (
				<p key={note}>{note}</p>
			))}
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
	/**
	 * True while no choice can change. The buttons stay in the focus order and ignore a click.
	 */
	blocked?: boolean;
}

/** A small set of exclusive choices. Each choice is a toggle button with a pressed state. */
export function Segmented<Value extends string>(
	props: SegmentedProps<Value>,
): JSX.Element {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would add a second border and legend box to this small control.
		<div class="vw-segmented" role="group" aria-label={props.label}>
			{props.choices.map((choice) => (
				<button
					key={choice.value}
					type="button"
					class="vw-btn"
					aria-pressed={choice.value === props.value}
					aria-disabled={props.blocked ? "true" : undefined}
					onClick={() => {
						if (!props.blocked) props.onChange(choice.value);
					}}
				>
					{choice.icon ? <Icon name={choice.icon} /> : null}
					<span>{choice.label}</span>
				</button>
			))}
		</div>
	);
}

/**
 * A status chip with a state color. The text carries the state, not the color alone. With
 * `icon`, the chip shows that icon in the place of its dot.
 */
export function Chip(props: {
	tone?: "success" | "warning" | "danger" | "accent";
	icon?: IconName;
	children: ComponentChildren;
}): JSX.Element {
	return (
		<span
			class={`vw-chip${props.tone ? ` vw-chip--${props.tone}` : ""}${props.icon ? " vw-chip--icon" : ""}`}
		>
			{props.icon ? <Icon name={props.icon} /> : null}
			{props.children}
		</span>
	);
}

/**
 * Selector of the controls of a row and of the parts with a click of their own: a folded list, a
 * help text and a row menu with its padding. A click on one of them does not open the row.
 */
const ROW_CONTROLS =
	"a,button,input,select,textarea,summary,label,details,.vw-tip,.vw-menu-wrap";

/** Find the table row of an item, which gets the focus back when the detail of the item closes. */
export function findRow(id: string): HTMLElement | null {
	return (
		Array.from(document.querySelectorAll<HTMLElement>("tr[data-row]")).find(
			(row) => row.dataset.row === id,
		) ?? null
	);
}

/** Properties of a table row. */
interface RowProps {
	/** Id of the item of the row. {@link findRow} finds the row by it. */
	id: string;
	/** True while the detail of this row is open. */
	selected?: boolean;
	/**
	 * Open the detail of the row. Without it, the row has no detail: it is not a Tab stop and a
	 * click on it does nothing.
	 */
	onOpen?(): void;
	/**
	 * True while the row cannot open its detail, for example while its data is not current. The
	 * row keeps its place in the Tab order, has `aria-disabled`, and ignores a click and Enter.
	 */
	blocked?: boolean;
	children: ComponentChildren;
}

/**
 * One row of a row table (`vw-table--rows`). A click on each part of a row with a detail opens
 * the detail. The row is a Tab stop, and Enter on it opens the detail. A click or a key on a
 * control inside the row does only the action of that control. The row keeps one real link for
 * assistive technology: put a {@link Link} with `skipTab` in its first cell.
 */
export function Row(props: RowProps): JSX.Element {
	const { onOpen } = props;
	if (!onOpen)
		return (
			<tr
				data-row={props.id}
				class={props.selected ? "is-selected" : undefined}
			>
				{props.children}
			</tr>
		);
	return (
		<tr
			data-row={props.id}
			class={`vw-focusable${props.selected ? " is-selected" : ""}`}
			// The row opens its detail, so the keyboard must reach it. The link inside the row is
			// out of the Tab order, so a row is one stop.
			tabIndex={0}
			aria-disabled={props.blocked ? "true" : undefined}
			onClick={(event) => {
				if (props.blocked) return;
				// A control that its own click removed, like a menu action, is not a part of the row.
				if (
					!(event.target instanceof Element) ||
					!event.currentTarget.contains(event.target)
				)
					return;
				const control = event.target.closest(ROW_CONTROLS);
				if (control && event.currentTarget.contains(control)) return;
				// A drag that selects text in the row is not a click on the row.
				if (getSelection()?.toString()) return;
				onOpen();
			}}
			onKeyDown={(event) => {
				if (event.key !== "Enter" || event.target !== event.currentTarget)
					return;
				event.preventDefault();
				if (!props.blocked) onOpen();
			}}
		>
			{props.children}
		</tr>
	);
}

/** Find the title of the screen, which gets the focus when no better target exists. */
export function screenTitle(): HTMLElement | null {
	return document.querySelector<HTMLElement>("#vw-main h1");
}

/** Properties of the paging control of a list. */
interface PagerProps {
	/** Route of the page before this one. `null` when this page is the first one. */
	previous: Route | null;
	/** Route of the page after this one. `null` when this page is the last one. */
	next: Route | null;
	/** Row count of a page now. */
	size: PageSize;
	/** Give the route of the first page with another row count. */
	resize(size: PageSize): Route;
	/** Text of the next link, when the plain word is not enough. */
	nextText?: string;
	/**
	 * True while the list does not show the data of its place, so a cursor of the list is not
	 * valid. The two directions then show as blocked buttons, and the row count keeps its value.
	 */
	blocked?: boolean;
	/** More links, before the two page links. */
	children?: ComponentChildren;
}

/**
 * The paging control of a list: "Previous", "Next" and the row count of a page. The position and
 * the row count are in the URL, and the service gives each page. A direction without a page
 * shows as a blocked button, so the two controls keep their places. After a step, the screen
 * heading has the focus.
 */
export function Pager(props: PagerProps): JSX.Element {
	const { navigate } = useConsole();
	const translator = useTranslator();
	const id = useId();
	/** One direction: a link when a page exists there, else a blocked button. */
	const step = (route: Route | null, text: string) =>
		route && !props.blocked ? (
			<Link
				route={route}
				class="vw-btn vw-btn--outline"
				// The link can change to a blocked button on the new page, and the focus would
				// then go to the document. The screen heading is the start of the new page.
				onGo={() => screenTitle()?.focus()}
			>
				{text}
			</Link>
		) : (
			<Button class="vw-btn vw-btn--outline" blocked>
				{text}
			</Button>
		);
	return (
		<nav class="vw-paging" aria-label={translator.t("common.paging")}>
			{props.children}
			{step(props.previous, translator.t("common.previous"))}
			{step(props.next, props.nextText ?? translator.t("common.next"))}
			<div class="vw-paging-size">
				<label for={id}>{translator.t("common.rows")}</label>
				<select
					id={id}
					class="vw-select"
					value={String(props.size)}
					aria-disabled={props.blocked ? "true" : undefined}
					onChange={(event) => {
						if (props.blocked) {
							// A select has no read-only state, so the control takes its value back.
							event.currentTarget.value = String(props.size);
							return;
						}
						const size = OWNER_PAGE_SIZES.find(
							(item) => String(item) === event.currentTarget.value,
						);
						if (size !== undefined && size !== props.size)
							navigate(props.resize(size));
					}}
				>
					{OWNER_PAGE_SIZES.map((size) => (
						<option key={size} value={String(size)}>
							{size}
						</option>
					))}
				</select>
			</div>
		</nav>
	);
}

/** How the help text of a metric shows: by pointer and focus, always, or never. */
type TipState = "auto" | "open" | "closed";

/**
 * The help text of a metric or of a term, behind a small button. It shows while the pointer is on the button,
 * while the button has the focus, and after a touch. A second touch, a touch on another part of
 * the page and Escape close it. Escape also closes a text that the pointer opened, when the
 * button does not have the focus. The text is the description of the button, so a screen reader
 * reads it with the button.
 */
export function Tip(props: { label: string; text: string }): JSX.Element {
	const translator = useTranslator();
	const id = useId();
	const wrap = useRef<HTMLSpanElement>(null);
	const hovered = useRef(false);
	const [state, setState] = useState<TipState>("auto");
	useEffect(() => {
		/** Tell if an event target is a part of this help text or its button. */
		const inside = (target: EventTarget | null) =>
			target instanceof Node && wrap.current?.contains(target) === true;
		/** Close the text with Escape, when the text shows. */
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const shows =
				state === "open" ||
				(state === "auto" &&
					(hovered.current || inside(document.activeElement)));
			if (!shows) return;
			// Escape closes the help text and not the dialog around it.
			event.preventDefault();
			event.stopPropagation();
			setState("closed");
		};
		/**
		 * Close the text for a press outside it. Some browsers do not move the focus for a
		 * touch, so the blur of the button is not enough.
		 */
		const onPress = (event: Event) => {
			if (state === "open" && !inside(event.target)) setState("closed");
		};
		document.addEventListener("keydown", onKey, true);
		document.addEventListener("pointerdown", onPress, true);
		return () => {
			document.removeEventListener("keydown", onKey, true);
			document.removeEventListener("pointerdown", onPress, true);
		};
	}, [state]);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the pointer events only record the hover and reset the state that Escape set. The button inside is the control.
		<span
			ref={wrap}
			class={`vw-tip${state === "auto" ? "" : ` is-${state}`}`}
			onMouseEnter={() => {
				hovered.current = true;
			}}
			onMouseLeave={() => {
				hovered.current = false;
				if (state === "closed") setState("auto");
			}}
		>
			<button
				type="button"
				class="vw-tip-btn vw-focusable"
				aria-label={translator.t("common.help", { label: props.label })}
				aria-describedby={id}
				aria-expanded={state === "open"}
				onClick={(event) => {
					// Some browsers do not focus a button on a click. The focus lets the keyboard
					// continue from the button.
					event.currentTarget.focus();
					setState(state === "open" ? "closed" : "open");
				}}
				onBlur={() => setState("auto")}
			>
				<Icon name="info" />
			</button>
			<span id={id} role="tooltip" class="vw-tip-text">
				{props.text}
			</span>
		</span>
	);
}

/** One metric of a metric row. */
export interface Metric {
	/** Name of the metric. */
	label: string;
	/**
	 * Short name for a phone, where two cards share one row. A wide window and the help
	 * button use `label`. Without it, each width shows `label`.
	 */
	short?: string;
	/** Value of the metric. */
	value: ComponentChildren;
	/** Short note below the value: a unit, an exact time or a limit. */
	note?: ComponentChildren;
	/** Help text in plain words, which shows on request. */
	help?: string;
	/**
	 * A help control of the screen beside the label, in place of the help button of `help`. A
	 * screen with its own help component uses it, so the cards stay one component.
	 */
	aside?: ComponentChildren;
}

/**
 * The group of metric cards above a table. Each metric is one card of the same size: the label
 * and its help above, the value below. A wide window shows the cards in one row of equal
 * columns, and a phone shows two in each row. `caption` says what the metrics count, such as
 * the totals of one page. It shows below the cards and belongs to the group.
 */
export function Metrics(props: {
	/** Name of the group for assistive technology. */
	label: string;
	metrics: readonly Metric[];
	/** One short line below the cards. */
	caption?: string;
}): JSX.Element {
	return (
		<div class="vw-metric-group">
			<dl class="vw-metrics" aria-label={props.label}>
				{props.metrics.map((metric) => (
					<div class="vw-metric" key={metric.label}>
						<dt>
							{metric.short === undefined ? (
								metric.label
							) : (
								<>
									<span class="vw-only-desk">{metric.label}</span>
									<span class="vw-only-phone">{metric.short}</span>
								</>
							)}
							{metric.aside ??
								(metric.help ? (
									<Tip label={metric.label} text={metric.help} />
								) : null)}
						</dt>
						<dd>
							<span class="vw-metric-value">{metric.value}</span>
							{metric.note ? (
								<span class="vw-metric-note">{metric.note}</span>
							) : null}
						</dd>
					</div>
				))}
			</dl>
			{props.caption ? <p class="vw-metric-caption">{props.caption}</p> : null}
		</div>
	);
}

/**
 * Make the metric of an instant. Its value is the age of the instant, such as "20 days ago", and
 * its note is the exact time in the time zone of the owner. An absent instant shows `absent` and no note. `short` is the
 * short name of the metric for a phone.
 */
export function ageMetric(
	translator: Translator,
	label: string,
	at: string | number | null | undefined,
	options: { absent?: string; help?: string; short?: string } = {},
): Metric {
	const iso = isoInstant(at);
	if (iso === undefined)
		return {
			label,
			value: options.absent ?? translator.t("common.unknown"),
			help: options.help,
			short: options.short,
		};
	return {
		label,
		value: formatAge(translator, at),
		note: <time dateTime={iso}>{formatDateTime(translator, at)}</time>,
		help: options.help,
		short: options.short,
	};
}

/**
 * An instant as its age with the exact time after it, in the time zone of the owner, for a fact of a detail. An absent
 * instant shows `absent`. With `short`, it shows only the age, with short unit names, for a
 * place without room: the exact time is then the title of the time element.
 */
export function Age(props: {
	at: string | number | null | undefined;
	absent?: string;
	short?: boolean;
}): JSX.Element {
	const translator = useTranslator();
	const iso = isoInstant(props.at);
	if (iso === undefined)
		return <>{props.absent ?? translator.t("common.unknown")}</>;
	if (props.short)
		return (
			<time dateTime={iso} title={formatDateTime(translator, props.at)}>
				{formatAge(translator, props.at, Date.now(), "short")}
			</time>
		);
	return (
		<>
			{formatAge(translator, props.at)}
			{" · "}
			<time dateTime={iso}>{formatDateTime(translator, props.at)}</time>
		</>
	);
}
