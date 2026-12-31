/**
 * Activity screen: the changes of the vault newest first, with the client of each change, the
 * filters by client, folder and path that apply without a button, and for one change its facts
 * and the diff of its text. The
 * detail opens in a modal window above the list: a wide window in the center of a desktop, and
 * the full screen of a phone.
 *
 * Paths and note text are hostile input. The screen writes them as text nodes only, shows a
 * path through {@link safePath} and a note line through {@link visibleControls}.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { type DiffLine, type LineDiff, lineDiff } from "@console/diff";
import { formatCompact, formatDateTime, formatSize } from "@console/format";
import { type Live, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { boundedLoad } from "@console/poller";
import { parseRoute, type Route, routeHref, rowsOf } from "@console/router";
import { safePath, visibleControls } from "@console/safe-text";
import { clientName } from "@console/screens/clients";
import {
	ageMetric,
	Button,
	Dialog,
	failureText,
	findRow,
	Heading,
	Icon,
	Link,
	Loaded,
	Metrics,
	Pager,
	Row,
	reload,
	Skeleton,
	screenTitle,
	TableArea,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	OWNER_ACTIVITY_LIMITS,
	OWNER_CONSOLE_CLIENT_ID,
	type OwnerActivityDetail,
	OwnerActivityDetailSchema,
	type OwnerActivityDiff,
	type OwnerActivityEntry,
	type OwnerActivityPage,
	OwnerActivityPageSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";

/** Route of the activity screen. */
type ActivityRoute = Extract<Route, { screen: "activity" }>;

/** Data of one load of the screen. */
interface ActivityData {
	/**
	 * Name of the filters, the range and the page size of `page`. The screen keeps the data of
	 * the earlier name while a new one loads, so the data says what it belongs to.
	 */
	range: string;
	/** One page of changes. */
	page: OwnerActivityPage;
	/**
	 * First page of registered clients, for the client filter. `null` when its read failed. The
	 * filter then offers only the clients of the page.
	 */
	clients: ListClientsResult | null;
}

/**
 * Give the API path of one page of changes. `route` gives the filters and the range, and `limit`
 * the largest entry count.
 */
export function activityPagePath(
	route: Pick<
		ActivityRoute,
		"client" | "folder" | "query" | "before" | "after"
	>,
	limit: number,
): string {
	const query = new URLSearchParams({ limit: String(limit) });
	if (route.before !== undefined) query.set("before", String(route.before));
	else if (route.after !== undefined) query.set("after", String(route.after));
	if (route.client !== undefined) query.set("client", route.client);
	if (route.folder !== undefined) query.set("path_prefix", route.folder);
	if (route.query !== undefined) query.set("query", route.query);
	return `/activity?${query}`;
}

/**
 * A letter of a right-to-left script: the Hebrew, Arabic, Syriac, Thaana and N'Ko blocks, their
 * presentation forms, and the right-to-left blocks of the supplementary planes.
 */
const RIGHT_TO_LEFT =
	/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/**
 * The text of a vault path, with each hidden or direction character as a code (see
 * {@link safePath}). The codes are a part of the text, so they are in the name of a link around
 * it. A path with a right-to-left letter has one `bdi` run for each part between two slashes, in
 * a left-to-right run, so the parts keep the path order. Another path is one run. Each run has
 * the left-to-right direction. Without it, a run takes the direction of its first strong letter,
 * and `אb.md` and `b.mdא` show the same. Some mixes of right-to-left letters and digits can
 * still look the same.
 */
export function PathName({ path }: { path: string }): JSX.Element {
	if (!RIGHT_TO_LEFT.test(path))
		return <bdi dir="ltr">{safePath(path).text}</bdi>;
	const parts = path.split("/");
	return (
		<span dir="ltr">
			{parts.flatMap((part, index) => [
				index > 0 ? "/" : null,
				// The parts of one path have a fixed order, so the index is the identity of a part.
				<bdi key={index} dir="ltr">
					{safePath(part).text}
				</bdi>,
			])}
		</span>
	);
}

/**
 * The mark of a path that holds hidden or direction characters. It says why the path shows
 * codes. It renders nothing for a plain path.
 */
export function PathMark({ path }: { path: string }): JSX.Element | null {
	const translator = useTranslator();
	if (!safePath(path).hidden) return null;
	return (
		<small class="vw-path-mark">
			<Icon name="alert" />
			{translator.t("activity.path.hidden")}
		</small>
	);
}

/** Text of the operation of a change. */
export function operationText(
	translator: Translator,
	entry: OwnerActivityEntry,
): string {
	return translator.t(`activity.op.${entry.op}`);
}

/**
 * Name that the owner reads for the origin of a change: the owner console, or the client name
 * that the server gave. The server gives the raw client ID for a client without a name.
 */
export function originText(
	translator: Translator,
	entry: OwnerActivityEntry,
): string {
	return entry.client === null ? translator.t("app.name") : entry.client.name;
}

/** Sign of a changed line. The minus is the minus sign, not a hyphen. */
const SIGNS = { add: "+", remove: "−" } as const;

/** One line of the diff list: its two line numbers, its sign with a spoken word, and its text. */
function DiffRow({ line }: { line: DiffLine }): JSX.Element {
	const translator = useTranslator();
	const tone =
		line.kind === "add"
			? " vw-diff-plus"
			: line.kind === "remove"
				? " vw-diff-minus"
				: "";
	return (
		<li class={`vw-diff-line${tone}`}>
			<span class="vw-diff-no">{line.before}</span>
			<span class="vw-diff-no">{line.after}</span>
			{line.kind === "same" ? (
				<span class="vw-diff-sign" />
			) : (
				<>
					<span class="vw-diff-sign" aria-hidden="true">
						{SIGNS[line.kind]}
					</span>
					<span class="vw-sr">
						{translator.t(
							line.kind === "add"
								? "activity.diff.added"
								: "activity.diff.removed",
						)}
					</span>
				</>
			)}
			<span class="vw-diff-text">{visibleControls(line.text)}</span>
		</li>
	);
}

/** The result of a line diff: the changed lines, or the reason that no line shows. */
function DiffLines({ diff }: { diff: LineDiff }): JSX.Element {
	const translator = useTranslator();
	if (diff.kind === "identical")
		return <p class="vw-notice">{translator.t("activity.diff.identical")}</p>;
	if (diff.kind === "same_lines")
		return (
			<p class="vw-notice">
				{translator.t("activity.diff.same_lines")}{" "}
				{translator.t(`activity.diff.ending.${diff.ending}`)}
			</p>
		);
	if (diff.kind === "too_many")
		return (
			<p class="vw-notice">
				{translator.t("activity.diff.too_many", {
					before: diff.before,
					after: diff.after,
				})}
			</p>
		);
	const shown = diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
	/** A row that counts the lines without change that the list does not show. */
	const gap = (count: number, key: string) =>
		count > 0 ? (
			<li class="vw-diff-gap" key={key}>
				{translator.plural("activity.diff.skipped", count)}
			</li>
		) : null;
	return (
		<>
			<p class="vw-note">
				{translator.t("activity.diff.summary", {
					added: diff.added,
					removed: diff.removed,
				})}{" "}
				{translator.t("activity.diff.legend")}
			</p>
			<ul class="vw-diff" aria-label={translator.t("activity.diff.lines")}>
				{diff.hunks.map((hunk, index) => {
					const first = hunk.lines[0];
					const key = `${first?.before ?? ""}:${first?.after ?? ""}`;
					return [
						gap(hunk.skipped, `gap:${key}`),
						...hunk.lines.map((line) => (
							<DiffRow
								key={`${line.kind}:${line.before ?? ""}:${line.after ?? ""}`}
								line={line}
							/>
						)),
						index === diff.hunks.length - 1 && diff.cut === 0
							? gap(diff.tail, "gap:tail")
							: null,
					];
				})}
			</ul>
			{diff.cut > 0 ? (
				<p class="vw-notice" role="note">
					{translator.t("activity.diff.cut", { shown, cut: diff.cut })}
				</p>
			) : null}
			{diff.ending === "same" ? null : (
				// No line shows the line feed at the end of the text, so a sentence says its change.
				<p class="vw-note">
					{translator.t(`activity.diff.ending.${diff.ending}`)}
				</p>
			)}
		</>
	);
}

/**
 * The text change of one change: a sentence for its state, and the lines when the server gave
 * text. The line diff runs one time for each detail.
 */
function TextChange({ diff }: { diff: OwnerActivityDiff }): JSX.Element {
	const translator = useTranslator();
	const lines = useMemo((): LineDiff | "empty" | null => {
		if (diff.state === "text") return lineDiff(diff.before, diff.after);
		if (diff.state === "created")
			return diff.after === "" ? "empty" : lineDiff("", diff.after);
		if (diff.state === "deleted")
			return diff.before === "" ? "empty" : lineDiff(diff.before, "");
		return null;
	}, [diff]);
	return (
		<>
			{diff.state === "text" ? null : (
				<p class="vw-prose">{translator.t(`activity.diff.${diff.state}`)}</p>
			)}
			{lines === "empty" ? (
				<p class="vw-notice">{translator.t("activity.diff.empty")}</p>
			) : lines ? (
				<DiffLines diff={lines} />
			) : null}
		</>
	);
}

/**
 * One change in the reading order of the owner: one line of key facts, the earlier path of a
 * rename, the other facts in a closed disclosure, and then the text change. The closed disclosure
 * is one row, so the text change stays near the top, and a long diff does not put the facts far
 * below it.
 */
function ChangeDetail({
	detail,
}: {
	detail: OwnerActivityDetail;
}): JSX.Element {
	const translator = useTranslator();
	const { entry } = detail;
	const notKept = translator.t("activity.detail.notKept");
	const heading = useId();
	return (
		<>
			<PathMark path={entry.path} />
			<p class="vw-keyfacts">
				{`${operationText(translator, entry)} · ${originText(translator, entry)} · ${formatDateTime(translator, entry.at)}`}
			</p>
			{entry.from_path === null ? null : (
				<p class="vw-keyfacts vw-path">
					{`${translator.t("activity.from")}: `}
					<PathName path={entry.from_path} />{" "}
					<PathMark path={entry.from_path} />
				</p>
			)}
			<details class="vw-more">
				<summary>{translator.t("activity.detail.more")}</summary>
				<dl class="vw-pairs" aria-label={translator.t("activity.detail.facts")}>
					{entry.client === null ? null : (
						<>
							<dt>{translator.t("activity.detail.clientId")}</dt>
							<dd class="vw-mono">{safePath(entry.client.id).text}</dd>
						</>
					)}
					<dt>{translator.t("activity.detail.revision")}</dt>
					<dd>{entry.rev}</dd>
					<dt>{translator.t("activity.detail.size")}</dt>
					<dd>
						{entry.size === null ? notKept : formatSize(translator, entry.size)}
					</dd>
					<dt>{translator.t("activity.detail.kind")}</dt>
					<dd>
						{entry.kind === null
							? notKept
							: translator.t(`activity.kind.${entry.kind}`)}
					</dd>
					<dt>{translator.t("activity.detail.sequence")}</dt>
					<dd>{entry.seq}</dd>
				</dl>
			</details>
			<section aria-labelledby={heading}>
				<h3 id={heading} class="vw-subhead">
					{translator.t("activity.diff.title")}
				</h3>
				<TextChange diff={detail.diff} />
			</section>
		</>
	);
}

/** The detail read of the open change. */
interface DetailRead {
	/** Result of the read. `null` while it runs. */
	readonly result: ApiResult<OwnerActivityDetail> | null;
	/** Read the detail again, after a failure. */
	retry(): void;
}

/**
 * Read the detail of the change `seq` one time. The read is not a poll: a detail holds up to
 * two texts of 256 KiB, and a change of the feed never changes. The read has the time limit of
 * a screen load. It stops, and its answer is dropped, when `seq` changes or the screen leaves.
 * A close drops the held answer, so a later opening of the same change shows no earlier text
 * while its own read runs.
 */
function useDetail(seq: number | undefined): DetailRead {
	const { api } = useConsole();
	const [held, setHeld] = useState<{
		seq: number;
		result: ApiResult<OwnerActivityDetail>;
	} | null>(null);
	const [attempt, setAttempt] = useState(0);
	// `attempt` starts a new read of the same change.
	useEffect(() => {
		if (seq === undefined) {
			setHeld(null);
			return;
		}
		let current = true;
		const controller = new AbortController();
		void boundedLoad(
			(signal) =>
				api.read(`/activity/${seq}`, OwnerActivityDetailSchema, signal),
			controller,
		).then((result) => {
			if (current) setHeld({ seq, result });
		});
		return () => {
			current = false;
			controller.abort();
		};
	}, [api, seq, attempt]);
	return {
		result: held && held.seq === seq ? held.result : null,
		retry: () => {
			setHeld(null);
			setAttempt((count) => count + 1);
		},
	};
}

/** The body of the detail: the loading state, the failure with its recovery, or the change. */
function DetailBody({ read }: { read: DetailRead }): JSX.Element {
	const translator = useTranslator();
	const { result } = read;
	if (result === null) return <Skeleton />;
	if (result.ok) return <ChangeDetail detail={result.data} />;
	const { failure } = result;
	if (failure.kind === "refused" && failure.status === 404)
		return <p class="vw-notice">{translator.t("activity.detail.gone")}</p>;
	const reloads = failure.kind === "session" || failure.kind === "mismatch";
	return (
		<div class="vw-notice vw-notice--danger" role="alert">
			<p>
				{translator.t("activity.detail.failed")}{" "}
				{failureText(translator, failure)}
			</p>
			<Button
				class="vw-btn vw-btn--outline"
				onClick={reloads ? reload : read.retry}
			>
				{translator.t(
					failure.kind === "session"
						? "state.session.reload"
						: failure.kind === "mismatch"
							? "state.mismatch.reload"
							: "common.retry",
				)}
			</Button>
		</div>
	);
}

/** One choice of the client filter. */
interface ClientChoice {
	/** Client ID that the filter sends. */
	id: string;
	/** Name that the owner reads. */
	name: string;
}

/**
 * List the choices of the client filter: the owner console, the registered clients, the clients
 * of the page that the registry does not list, and the client of the URL when no list names it.
 * `data` is `null` while the screen has no data. The client of the URL shows through
 * {@link safePath}, because the URL is hostile input.
 */
function clientChoices(
	translator: Translator,
	data: ActivityData | null,
	selected: string | undefined,
): ClientChoice[] {
	const choices: ClientChoice[] = [
		{ id: OWNER_CONSOLE_CLIENT_ID, name: translator.t("app.name") },
		...(data?.clients?.clients ?? []).map((client) => ({
			id: client.client_id,
			name: clientName(client),
		})),
		...(data?.page.entries ?? []).flatMap((entry) =>
			entry.client ? [{ id: entry.client.id, name: entry.client.name }] : [],
		),
		...(selected === undefined
			? []
			: [{ id: selected, name: safePath(selected).text }]),
	];
	return choices.filter(
		(choice, index) =>
			choices.findIndex((other) => other.id === choice.id) === index,
	);
}

/** Milliseconds between the last key in a text filter and the read with that filter. */
export const FILTER_WAIT = 300;

/** The values of the three filter controls. An empty text is a filter that is not set. */
interface FilterValues {
	/** Client ID of the client filter. */
	readonly client: string;
	/** Folder of the folder filter, as the owner wrote it. */
	readonly folder: string;
	/** Text that the path must contain, as the owner wrote it. */
	readonly query: string;
}

/** Give the filter values of a route. */
function filtersOf(route: ActivityRoute): FilterValues {
	return {
		client: route.client ?? "",
		folder: route.folder ?? "",
		query: route.query ?? "",
	};
}

/** Tell if a route has a filter. A range and a page size are not filters. */
function isFiltered(route: ActivityRoute): boolean {
	return (
		route.client !== undefined ||
		route.folder !== undefined ||
		route.query !== undefined
	);
}

/**
 * Give the focus to a filter control that never leaves the page: the control that opens the
 * filters of a phone, or the client filter of a wide window, where the first one does not show
 * and cannot hold the focus.
 */
function focusFilters(form: HTMLElement | null): void {
	const toggle = form?.querySelector<HTMLElement>(".vw-filter-toggle");
	toggle?.focus();
	if (document.activeElement !== toggle)
		form?.querySelector<HTMLElement>("select")?.focus();
}

/** The result of the last filter change, for the live region of the filters. */
interface FilterResult {
	/** Number of the result. A new number is a new sentence for a screen reader. */
	readonly id: number;
	/** The sentence. */
	readonly text: string;
}

/** Properties of the filter form. */
interface FiltersProps {
	/** Route of the screen. It holds the filters that the list shows. */
	route: ActivityRoute;
	/** Choices of the client filter. */
	choices: readonly ClientChoice[];
	/** Result of the last filter change. `null` before the first one. */
	result: FilterResult | null;
	/** Remove each filter of the route and move the focus to a control that stays. */
	onClear(): void;
}

/**
 * The filter form. It has no button to apply: the client filter applies at once, and a text
 * filter applies {@link FILTER_WAIT} milliseconds after the last key, or at once on Enter. A new
 * filter replaces the history entry and starts at the newest change. The controls follow the URL
 * when another action changes it, for example Back.
 *
 * An edit applies only to the place where the owner made it. When the URL is not the URL of the
 * route that the form shows, a navigation started and the edit does not apply. The check reads
 * the URL at that moment, because the cleanup of an effect runs later than a navigation. While a
 * detail is open, an edit waits, and it applies when the detail closes. No wait starts while a
 * text composition is open: the text that is not committed is not a filter.
 *
 * The form never changes a value: a value with
 * a hidden or direction character stays as it is, and a sentence below the form shows the value
 * with its codes. A phone folds the fields into one control. The form stays mounted while the
 * list changes, so the focus stays in a field.
 */
function Filters(props: FiltersProps): JSX.Element {
	const { navigate } = useConsole();
	const translator = useTranslator();
	const { route } = props;
	const [values, setValues] = useState(() => filtersOf(route));
	const [open, setOpen] = useState(false);
	// The values of the controls now, for the timer, which runs after a later render.
	const draft = useRef(values);
	// The values that the route got from this form. Other values in the route came from outside.
	const applied = useRef(values);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	// True between the start and the end of a text composition of an input method.
	const composing = useRef(false);
	const element = useRef<HTMLFormElement>(null);
	const id = useId();
	const href = routeHref(route);
	/** Stop the wait of a text filter. */
	const stop = () => {
		if (timer.current !== null) clearTimeout(timer.current);
		timer.current = null;
	};
	/** Put the values of the controls in the URL now, when they differ from the ones there. */
	const apply = () => {
		stop();
		// A navigation changes the URL at once and the route of this render later.
		const here = parseRoute(location.pathname, location.search);
		if (routeHref(here) !== href) return;
		// The detail is a modal window. A new filter would close it and drop its focus.
		if (route.seq !== undefined) return;
		const next = draft.current;
		const last = applied.current;
		if (
			next.client === last.client &&
			next.folder === last.folder &&
			next.query === last.query
		)
			return;
		applied.current = next;
		// New filters start at the newest change and close the open detail. A filter is literal:
		// the form sends each value as the owner wrote it.
		navigate(
			{
				screen: "activity",
				client: next.client || undefined,
				folder: next.folder || undefined,
				query: next.query || undefined,
				size: route.size,
			},
			{ replace: true },
		);
	};
	const applyRef = useRef(apply);
	applyRef.current = apply;
	/** Keep a new value of one control. */
	const change = (part: Partial<FilterValues>) => {
		draft.current = { ...draft.current, ...part };
		setValues(draft.current);
	};
	/** Keep a new text and start the wait again, except during a text composition. */
	const write = (part: Partial<FilterValues>) => {
		change(part);
		stop();
		if (!composing.current)
			timer.current = setTimeout(() => applyRef.current(), FILTER_WAIT);
	};
	/** Apply a text filter at once on Enter. Enter that ends a text composition is not one. */
	const onKey = (event: KeyboardEvent) => {
		if (event.key !== "Enter" || event.isComposing) return;
		event.preventDefault();
		apply();
	};
	const { client, folder, query } = filtersOf(route);
	useEffect(() => {
		const last = applied.current;
		if (
			client === last.client &&
			folder === last.folder &&
			query === last.query
		)
			return;
		// Another action changed the filters of the URL: Back, a link, or the clear control.
		if (timer.current !== null) clearTimeout(timer.current);
		timer.current = null;
		applied.current = { client, folder, query };
		draft.current = applied.current;
		setValues(applied.current);
	}, [client, folder, query]);
	// An edit that could not apply, because a detail was open or a navigation ran, applies at
	// the new place when no wait and no composition is open.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the effect runs for each new place, which `href` names.
	useEffect(() => {
		if (timer.current === null && !composing.current) applyRef.current();
	}, [href]);
	useEffect(() => {
		const form = element.current;
		/** Stop the wait: the text of an open composition is not committed. */
		const start = () => {
			composing.current = true;
			if (timer.current !== null) clearTimeout(timer.current);
			timer.current = null;
		};
		/**
		 * Start the wait for the committed text. Some browsers send the last input event before
		 * this event and some after it, and each order starts one wait.
		 */
		const end = () => {
			composing.current = false;
			if (timer.current !== null) clearTimeout(timer.current);
			timer.current = setTimeout(() => applyRef.current(), FILTER_WAIT);
		};
		form?.addEventListener("compositionstart", start);
		form?.addEventListener("compositionend", end);
		return () => {
			form?.removeEventListener("compositionstart", start);
			form?.removeEventListener("compositionend", end);
			if (timer.current !== null) clearTimeout(timer.current);
		};
	}, []);
	const fields = [
		{ name: "client", label: "activity.filter.client", value: values.client },
		{ name: "folder", label: "activity.filter.folder", value: values.folder },
		{ name: "query", label: "activity.filter.query", value: values.query },
	] as const;
	const active = fields.filter((field) => field.value !== "").length;
	/** Id of the warning of one field. `undefined` when its value has no hidden character. */
	const warning = (name: string, value: string) =>
		safePath(value).hidden ? `${id}-${name}-hidden` : undefined;
	return (
		// biome-ignore lint/a11y/useSemanticElements: a form keeps the submit event, and the role also names the landmark in a browser without the search element.
		<form
			ref={element}
			class="vw-filters"
			role="search"
			aria-label={translator.t("activity.filters")}
			onSubmit={(event) => {
				event.preventDefault();
				apply();
			}}
		>
			<Button
				class="vw-btn vw-btn--outline vw-filter-toggle"
				aria-expanded={open ? "true" : "false"}
				aria-controls={`${id}-panel`}
				aria-describedby={active > 0 ? `${id}-count` : undefined}
				onClick={() => setOpen(!open)}
			>
				<Icon name="next" />
				{translator.t("activity.filters")}
			</Button>
			<div
				id={`${id}-panel`}
				class="vw-filter-panel"
				data-open={open ? "true" : "false"}
			>
				<div class="vw-field">
					<label for={`${id}-client`}>
						{translator.t("activity.filter.client")}
					</label>
					<select
						id={`${id}-client`}
						class="vw-select"
						value={values.client}
						aria-describedby={warning("client", values.client)}
						onChange={(event) => {
							change({ client: event.currentTarget.value });
							apply();
						}}
					>
						<option value="">
							{translator.t("activity.filter.client.all")}
						</option>
						{props.choices.map((choice) => (
							<option key={choice.id} value={choice.id}>
								{choice.name}
							</option>
						))}
					</select>
				</div>
				<div class="vw-field">
					<label for={`${id}-folder`}>
						{translator.t("activity.filter.folder")}
					</label>
					<input
						id={`${id}-folder`}
						class="vw-input"
						type="text"
						autocomplete="off"
						spellcheck={false}
						maxLength={OWNER_ACTIVITY_LIMITS.filterChars}
						value={values.folder}
						aria-describedby={warning("folder", values.folder)}
						onInput={(event) => write({ folder: event.currentTarget.value })}
						onKeyDown={onKey}
					/>
				</div>
				<div class="vw-field">
					<label for={`${id}-query`}>
						{translator.t("activity.filter.query")}
					</label>
					<input
						id={`${id}-query`}
						class="vw-input"
						type="text"
						autocomplete="off"
						spellcheck={false}
						maxLength={OWNER_ACTIVITY_LIMITS.filterChars}
						value={values.query}
						aria-describedby={warning("query", values.query)}
						onInput={(event) => write({ query: event.currentTarget.value })}
						onKeyDown={onKey}
					/>
				</div>
			</div>
			{active > 0 ? (
				<div class="vw-filter-tools">
					<span id={`${id}-count`} class="vw-filter-count">
						{translator.plural("activity.filter.active", active)}
					</span>
					<Button
						class="vw-btn vw-btn--link"
						onClick={() => {
							// A text that still waits is not in the URL, so the form drops it here.
							stop();
							applied.current = { client: "", folder: "", query: "" };
							draft.current = applied.current;
							setValues(applied.current);
							props.onClear();
						}}
					>
						{translator.t("activity.filter.clear")}
					</Button>
				</div>
			) : null}
			{fields.map((field) => {
				const mark = warning(field.name, field.value);
				return mark ? (
					<p key={field.name} id={mark} class="vw-path-mark vw-filter-mark">
						<Icon name="alert" />
						{translator.t("activity.filter.hidden", {
							field: translator.t(field.label),
							value: safePath(field.value).text,
						})}
					</p>
				) : null;
			})}
			<p class="vw-sr" role="status" aria-live="polite">
				{props.result ? (
					<span key={props.result.id}>{props.result.text}</span>
				) : null}
			</p>
		</form>
	);
}

/** Tell if the current history entry is a detail that opened from the list. See `navigate`. */
function openedFromList(): boolean {
	return (history.state as { opened?: boolean } | null)?.opened === true;
}

/**
 * Say why a page has no change: no match in this range while older changes exist, no match for
 * the filters, or an empty history.
 */
function emptyText(
	translator: Translator,
	page: OwnerActivityPage,
	filtered: boolean,
): string {
	return translator.t(
		page.next_before !== null
			? "activity.range.empty"
			: filtered
				? "activity.empty.filtered"
				: "activity.empty",
	);
}

/** Properties of the change list. */
interface FeedProps {
	/** Route of the screen. */
	route: ActivityRoute;
	/** Name of the filters and the range that `page` belongs to. A new name is a new list. */
	range: string;
	/** Newest page that the poll gave. */
	page: OwnerActivityPage;
	/**
	 * True while `page` belongs to earlier filters or an earlier range and the read of the
	 * current ones runs. The list then shows a progress line, and assistive technology hears
	 * that it changes. Its rows open no detail and its pager is blocked, because a row and a
	 * cursor of the earlier filters are not valid for the current ones. Each control keeps its
	 * place in the focus order.
	 */
	busy: boolean;
	/** Remove each filter. The empty result of a filter offers it. */
	onClear(): void;
}

/**
 * The facts of the page, the list of changes and the paging control. While a detail is open, the
 * list keeps the page that showed when the detail opened, also when the filters of the URL change
 * behind the detail and their read runs or fails. The detail is a modal window, so the
 * list behind it is inert, and a poll must not move the row that gets the focus back. The list is
 * current again when the detail closes. "Previous" goes toward the newest change and "Next"
 * toward the oldest one, because the list is newest first.
 */
function Feed(props: FeedProps): JSX.Element {
	const { navigate } = useConsole();
	const translator = useTranslator();
	const { route, range, page } = props;
	const held = useRef<{ range: string; page: OwnerActivityPage } | null>(null);
	if (route.seq === undefined) held.current = null;
	else if (
		held.current === null ||
		(!props.busy && held.current.range !== range)
	)
		held.current = { range, page };
	const shown = held.current?.page ?? page;
	const filtered = isFiltered(route);
	const filters = {
		client: route.client,
		folder: route.folder,
		query: route.query,
	};
	const list: ActivityRoute = {
		screen: "activity",
		...filters,
		size: route.size,
	};
	const older: ActivityRoute | null =
		shown.next_before === null ? null : { ...list, before: shown.next_before };
	const newer: ActivityRoute | null =
		shown.next_after === null || shown.next_after === undefined
			? null
			: { ...list, after: shown.next_after };
	const ranged = route.before !== undefined || route.after !== undefined;
	const empty = shown.entries.length === 0;
	// A second detail replaces the first one. The entry keeps what it was: a detail that opened
	// from the list, or a detail of a direct link, which has no list entry behind it.
	const replaces = route.seq !== undefined;
	const opened = replaces ? openedFromList() : true;
	return (
		<div class="vw-wrap vw-feed" aria-busy={props.busy ? "true" : "false"}>
			{empty ? (
				<div class="vw-empty">
					<p>{emptyText(translator, shown, filtered)}</p>
					{filtered ? (
						<Button class="vw-btn vw-btn--outline" onClick={props.onClear}>
							{translator.t("activity.filter.clear")}
						</Button>
					) : null}
				</div>
			) : (
				<>
					<Metrics
						label={translator.t("common.pageTotals")}
						metrics={[
							{
								label: translator.t("activity.list"),
								value: formatCompact(translator, shown.entries.length),
							},
							ageMetric(
								translator,
								translator.t("activity.total.newest"),
								shown.entries[0]?.at,
								{ short: translator.t("activity.total.newest.short") },
							),
							ageMetric(
								translator,
								translator.t("activity.total.oldest"),
								shown.entries.at(-1)?.at,
								{ short: translator.t("activity.total.oldest.short") },
							),
						]}
					/>
					<p class="vw-note">{translator.t("common.pageTotals")}</p>
					<TableArea plain label={translator.t("activity.list")}>
						<table class="vw-table vw-table--rows">
							<thead>
								<tr>
									<th scope="col">{translator.t("activity.column.change")}</th>
									<th scope="col">
										{translator.t("activity.column.operation")}
									</th>
									<th scope="col">{translator.t("activity.filter.client")}</th>
									<th scope="col">{translator.t("activity.column.time")}</th>
								</tr>
							</thead>
							<tbody>
								{shown.entries.map((entry) => {
									const selected = entry.seq === route.seq;
									const detail: ActivityRoute = { ...route, seq: entry.seq };
									return (
										<Row
											key={entry.seq}
											id={String(entry.seq)}
											selected={selected}
											blocked={props.busy}
											onOpen={() =>
												navigate(detail, { opened, replace: replaces })
											}
										>
											<th scope="row" class="vw-cell-head vw-change">
												<span class="vw-cell-title">
													<Icon
														name={
															entry.kind === "blob" ? "archive" : "document"
														}
													/>
													<span class="vw-cell-main">
														{props.busy ? (
															// A row that is not current has no link to a detail.
															<span class="vw-row-link vw-path">
																<PathName path={entry.path} />
															</span>
														) : (
															<Link
																route={detail}
																class="vw-row-link vw-path"
																current={selected ? "true" : undefined}
																skipTab
																opened={opened}
																replace={replaces}
															>
																<PathName path={entry.path} />
															</Link>
														)}
														<PathMark path={entry.path} />
														{entry.from_path === null ? null : (
															<small>
																{`${translator.t("activity.from")}: `}
																<PathName path={entry.from_path} />{" "}
																<PathMark path={entry.from_path} />
															</small>
														)}
													</span>
												</span>
											</th>
											<td class="vw-cell-end">
												<span class="vw-cell-label">
													{`${translator.t("activity.column.operation")}: `}
												</span>
												{operationText(translator, entry)}
											</td>
											<td class="vw-fact vw-fact--fill vw-who">
												<span class="vw-cell-label">
													{`${translator.t("activity.filter.client")}: `}
												</span>
												{originText(translator, entry)}
											</td>
											<td class="vw-fact vw-when">
												<span class="vw-cell-label">
													{`${translator.t("activity.column.time")}: `}
												</span>
												{formatDateTime(translator, entry.at)}
											</td>
										</Row>
									);
								})}
							</tbody>
						</table>
					</TableArea>
				</>
			)}
			{!empty && older && filtered ? (
				<p class="vw-note">{translator.t("activity.range.short")}</p>
			) : null}
			{shown.floor_reached ? (
				<p class="vw-note">{translator.t("activity.floor")}</p>
			) : null}
			{older || newer || ranged || route.size ? (
				<Pager
					blocked={props.busy}
					previous={newer}
					next={older}
					nextText={empty ? translator.t("activity.range.next") : undefined}
					size={rowsOf(route)}
					resize={(size) => ({ screen: "activity", ...filters, size })}
				>
					{!ranged ? null : props.busy ? (
						<Button class="vw-btn vw-btn--outline" blocked>
							{translator.t("activity.newest")}
						</Button>
					) : (
						<Link route={list} class="vw-btn vw-btn--outline">
							{translator.t("activity.newest")}
						</Link>
					)}
				</Pager>
			) : null}
		</div>
	);
}

/** The activity screen. */
export function ActivityScreen({
	route,
}: {
	route: ActivityRoute;
}): JSX.Element {
	const { api, navigate } = useConsole();
	const translator = useTranslator();
	const { seq } = route;
	const limit = rowsOf(route);
	const filterKey = `${route.client ?? ""}\n${route.folder ?? ""}\n${route.query ?? ""}`;
	const range = `${filterKey}\n${route.before ?? ""}\n${route.after ?? ""}\n${limit}`;
	// The open change is not in the key: the list does not load again when a detail opens.
	const live = useLive<ActivityData>(
		`activity:${range}`,
		async (signal): Promise<ApiResult<ActivityData>> => {
			const [page, clients] = await Promise.all([
				api.read(
					activityPagePath(route, limit),
					OwnerActivityPageSchema,
					signal,
				),
				api.read("/clients", ListClientsResultSchema, signal),
			]);
			if (!page.ok) return page;
			return {
				ok: true,
				data: {
					range,
					page: page.data,
					clients: clients.ok ? clients.data : null,
				},
			};
		},
		true,
	);
	const detail = useDetail(seq);
	const closeRoute: ActivityRoute = { ...route, seq: undefined };
	/**
	 * Close the detail. A detail that opened from the list goes back to the list entry of the
	 * history, so Back does not open it again. A detail from a direct URL replaces its entry.
	 */
	const close = () => {
		if (openedFromList()) history.back();
		else navigate(closeRoute, { replace: true });
	};
	const { state } = live;
	const fresh = state.data?.range === range;
	// The rows of earlier filters stay only while the read of the current ones runs. After a
	// failure of that read, the screen shows the failure and no row of other filters. An open
	// detail keeps the list that showed it, so a failed read behind it does not remove the detail.
	const shown: Live<ActivityData> =
		fresh || state.failure === null || seq !== undefined
			? live
			: { ...live, state: { ...state, data: null } };
	const refused =
		shown.state.data === null &&
		state.failure?.kind === "refused" &&
		state.failure.status === 400;
	const filtered = isFiltered(route);
	const form = useRef<HTMLDivElement>(null);
	/** Remove each filter, in a new history entry, so Back shows the filters again. */
	const clear = () => {
		if (filtered) navigate({ screen: "activity", size: route.size });
		focusFilters(form.current);
	};
	// The live region says the result of each filter change, and not the first load or a poll.
	const said = useRef(filterKey);
	const waits = useRef(false);
	if (said.current !== filterKey) {
		said.current = filterKey;
		waits.current = true;
	}
	const [result, setResult] = useState<FilterResult | null>(null);
	const page = fresh ? (state.data?.page ?? null) : null;
	useEffect(() => {
		if (!waits.current || page === null) return;
		waits.current = false;
		const count = page.entries.length;
		setResult((last) => ({
			id: (last?.id ?? 0) + 1,
			text:
				count > 0
					? translator.plural("activity.filter.results", count)
					: emptyText(translator, page, filtered),
		}));
	}, [page, filtered, translator]);
	return (
		<>
			<Heading
				title={translator.t("nav.activity")}
				lead={translator.t("activity.lead")}
				live={live}
			/>
			{/* The form is outside the data area, so a failed read keeps the filters on screen. */}
			<div ref={form}>
				<Filters
					route={route}
					choices={clientChoices(translator, state.data, route.client)}
					result={result}
					onClear={clear}
				/>
			</div>
			{refused ? (
				<p class="vw-notice vw-notice--danger" role="alert">
					{translator.t("activity.filter.refused")}
				</p>
			) : (
				<Loaded live={shown}>
					{(data) => {
						const opened =
							seq === undefined
								? null
								: ((detail.result?.ok ? detail.result.data.entry : null) ??
									data.page.entries.find((entry) => entry.seq === seq) ??
									null);
						const fallback = translator.t("activity.detail.title", {
							seq: seq ?? "",
						});
						return (
							<>
								<Feed
									route={route}
									range={data.range}
									page={data.page}
									busy={!fresh}
									onClear={clear}
								/>
								{seq === undefined ? null : (
									<Dialog
										title={opened ? safePath(opened.path).text : fallback}
										name={
											<span class="vw-path">
												{opened ? <PathName path={opened.path} /> : fallback}
											</span>
										}
										detail
										onClose={close}
										// The row can leave the list while the detail is open.
										restore={() => findRow(String(seq)) ?? screenTitle()}
									>
										<DetailBody read={detail} />
									</Dialog>
								)}
							</>
						);
					}}
				</Loaded>
			)}
		</>
	);
}
