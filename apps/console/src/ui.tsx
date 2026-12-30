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
				navigate(props.route);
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

/** One fact of a fact grid. */
export interface Fact {
	/** Name of the fact. */
	label: string;
	/** Value of the fact. */
	value: ComponentChildren;
	/** Limit or source of the value. */
	note?: ComponentChildren;
}

/** A grid of named facts. It is a description list, not a row of cards. */
export function Facts(props: { label: string; facts: readonly Fact[] }) {
	return (
		<dl class="vw-stats" aria-label={props.label}>
			{props.facts.map((fact) => (
				<div class="vw-stat" key={fact.label}>
					<dt>{fact.label}</dt>
					<dd>{fact.value}</dd>
					{fact.note ? <small>{fact.note}</small> : null}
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
		case "refused": {
			const key = `error.${failure.code}`;
			if (translator.has(key))
				return translator.t(key, { limit: failure.limit ?? "" });
			return failure.message || translator.t("error.unavailable");
		}
	}
}

/** Reload the page, which starts the Cloudflare Access sign-in when the session ended. */
function reload(): void {
	location.reload();
}

/** Announce why a change failed. A session failure also gives the way to sign in again. */
export function FailureNotice({ failure }: { failure: ApiFailure | null }) {
	const translator = useTranslator();
	if (!failure) return null;
	return (
		<div class="vw-notice vw-notice--danger" role="alert">
			<p>{failureText(translator, failure)}</p>
			{failure.kind === "session" ? (
				<button type="button" class="vw-btn vw-btn--outline" onClick={reload}>
					{translator.t("state.session.reload")}
				</button>
			) : null}
		</div>
	);
}

/** Title and body texts of the full-screen state of a failure. */
function stateTexts(failure: ApiFailure): readonly [TextKey, TextKey] {
	if (failure.kind === "offline")
		return ["state.offline.title", "state.offline.body"];
	if (failure.kind === "session")
		return ["state.session.title", "state.session.body"];
	if (failure.kind === "refused" && failure.code === "blob_gc_unavailable")
		return ["storage.retry.title", "storage.retry.body"];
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
}

/** The state of a screen that has no data: what happened and how to recover. */
export function FailureState(props: FailureStateProps): JSX.Element {
	const translator = useTranslator();
	const [title, body] = stateTexts(props.failure);
	const session = props.failure.kind === "session";
	return (
		<div class="vw-state" role="alert">
			<Icon name={props.failure.kind === "offline" ? "refresh" : "alert"} />
			<h2 class="vw-h3">{translator.t(title)}</h2>
			<p>{translator.t(body)}</p>
			<button
				type="button"
				class="vw-btn vw-btn--outline"
				disabled={props.loading}
				onClick={session ? reload : props.retry}
			>
				{session
					? translator.t("state.session.reload")
					: props.loading
						? translator.t("common.working")
						: translator.t("common.retry")}
			</button>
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
	const session = state.failure?.kind === "session";
	return (
		<>
			{state.failure ? (
				<div class="vw-banner" role="status">
					<Icon name="alert" />
					<span class="vw-wrap">
						{translator.t(stateTexts(state.failure)[0])}.{" "}
						{liveText(translator, props.live)}
					</span>
					<button
						type="button"
						class="vw-btn vw-btn--outline vw-push"
						disabled={state.loading}
						onClick={session ? reload : () => void refresh()}
					>
						{session
							? translator.t("state.session.reload")
							: translator.t("common.retry")}
					</button>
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
 */
export function Dialog(props: DialogProps): JSX.Element {
	const translator = useTranslator();
	const id = useId();
	const element = useRef<HTMLDialogElement>(null);
	const restore = useRef(props.restore);
	restore.current = props.restore;
	useEffect(() => {
		const dialog = element.current;
		const opener = document.activeElement;
		if (dialog && !dialog.open) dialog.showModal();
		return () => {
			if (dialog?.open) dialog.close();
			const target =
				restore.current?.() ?? (opener instanceof HTMLElement ? opener : null);
			if (target?.isConnected) target.focus();
		};
	}, []);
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
					{props.title}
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
}

/** Ask before an action that stops access or deletes data. The effect is in plain words. */
export function ConfirmDialog(props: ConfirmProps): JSX.Element {
	const translator = useTranslator();
	return (
		<Dialog title={props.title} onClose={props.onClose} restore={props.restore}>
			<p>{props.body}</p>
			<FailureNotice failure={props.failure} />
			<div class="vw-actions">
				<button
					type="button"
					class="vw-btn vw-btn--outline"
					onClick={props.onClose}
				>
					{translator.t("common.cancel")}
				</button>
				<button
					type="button"
					class="vw-btn vw-btn--danger"
					disabled={props.pending}
					onClick={props.onConfirm}
				>
					{props.pending ? translator.t("common.working") : props.confirm}
				</button>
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
