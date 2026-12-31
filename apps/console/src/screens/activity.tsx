/**
 * Activity screen: the changes of the vault newest first, with the client of each change, the
 * filters by client, folder and path, and for one change its facts and the diff of its text. The
 * detail is a column beside the list, or a dialog on a narrow window.
 *
 * Paths and note text are hostile input. The screen writes them as text nodes only, shows a
 * path through {@link safePath} and a note line through {@link visibleControls}.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { type DiffLine, type LineDiff, lineDiff } from "@console/diff";
import { formatSize, formatUtcDateTime } from "@console/format";
import { useLive, useMedia } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { boundedLoad } from "@console/poller";
import type { Route } from "@console/router";
import { safePath, visibleControls } from "@console/safe-text";
import { clientName } from "@console/screens/clients";
import {
	Button,
	Dialog,
	failureText,
	Heading,
	Icon,
	Link,
	Loaded,
	reload,
	Skeleton,
	TableArea,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	OWNER_ACTIVITY_DEFAULT_PAGE,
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

/**
 * Media query of the window widths where the detail of a change is a dialog. Up to this width
 * the list and the detail are one column, so a detail below a long list would be off the screen.
 */
const DETAIL_DIALOG_QUERY = "(max-width: 1050px)";

/** Route of the activity screen. */
type ActivityRoute = Extract<Route, { screen: "activity" }>;

/** Data of one load of the screen. */
interface ActivityData {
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
	route: Pick<ActivityRoute, "client" | "folder" | "query" | "before">,
	limit: number,
): string {
	const query = new URLSearchParams({ limit: String(limit) });
	if (route.before !== undefined) query.set("before", String(route.before));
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

/** Find the list link of a change, which gets the focus back when its detail closes. */
function rowLink(seq: number): HTMLElement | null {
	return (
		Array.from(document.querySelectorAll<HTMLElement>("a[data-row]")).find(
			(link) => link.dataset.row === String(seq),
		) ?? null
	);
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
				{`${operationText(translator, entry)} · ${originText(translator, entry)} · ${formatUtcDateTime(translator, entry.at)}`}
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

/**
 * The filter form. It starts with the filters of the URL, and a submit puts new ones there. It
 * never changes a value: a value with a hidden or direction character stays as it is, and a
 * sentence below the form shows the value with its codes.
 */
function Filters(props: {
	route: ActivityRoute;
	choices: readonly ClientChoice[];
}): JSX.Element {
	const { navigate } = useConsole();
	const translator = useTranslator();
	const { route } = props;
	const [client, setClient] = useState(route.client ?? "");
	const [folder, setFolder] = useState(route.folder ?? "");
	const [query, setQuery] = useState(route.query ?? "");
	const id = useId();
	const filtered =
		route.client !== undefined ||
		route.folder !== undefined ||
		route.query !== undefined;
	/** Id of the warning of one field. `undefined` when its value has no hidden character. */
	const warning = (name: string, value: string) =>
		safePath(value).hidden ? `${id}-${name}-hidden` : undefined;
	const fields = [
		{ name: "client", label: "activity.filter.client", value: client },
		{ name: "folder", label: "activity.filter.folder", value: folder },
		{ name: "query", label: "activity.filter.query", value: query },
	] as const;
	return (
		<form
			class="vw-filters"
			aria-label={translator.t("activity.filters")}
			onSubmit={(event) => {
				event.preventDefault();
				// New filters start at the newest change and close the open detail.
				navigate({
					screen: "activity",
					client: client || undefined,
					// A filter is literal: the form sends each value as the owner wrote it.
					folder: folder || undefined,
					query: query || undefined,
				});
			}}
		>
			<div class="vw-field">
				<label for={`${id}-client`}>
					{translator.t("activity.filter.client")}
				</label>
				<select
					id={`${id}-client`}
					class="vw-select"
					value={client}
					aria-describedby={warning("client", client)}
					onChange={(event) => setClient(event.currentTarget.value)}
				>
					<option value="">{translator.t("activity.filter.client.all")}</option>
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
					value={folder}
					aria-describedby={warning("folder", folder)}
					onInput={(event) => setFolder(event.currentTarget.value)}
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
					value={query}
					aria-describedby={warning("query", query)}
					onInput={(event) => setQuery(event.currentTarget.value)}
				/>
			</div>
			<div class="vw-row vw-row--wrap">
				<Button type="submit" class="vw-btn vw-btn--outline">
					{translator.t("activity.filter.apply")}
				</Button>
				{filtered ? (
					<Link route={{ screen: "activity" }} class="vw-btn vw-btn--link">
						{translator.t("activity.filter.clear")}
					</Link>
				) : null}
			</div>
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
		</form>
	);
}

/** Tell if two pages show the same changes and the same range end. */
function samePage(a: OwnerActivityPage, b: OwnerActivityPage): boolean {
	return (
		a.next_before === b.next_before &&
		a.floor_reached === b.floor_reached &&
		a.entries.length === b.entries.length &&
		a.entries.every((entry, index) => entry.seq === b.entries[index]?.seq)
	);
}

/** Tell if the current history entry is a detail that opened from the list. See `navigate`. */
function openedFromList(): boolean {
	return (history.state as { opened?: boolean } | null)?.opened === true;
}

/** Properties of the change list. */
interface FeedProps {
	/** Route of the screen. */
	route: ActivityRoute;
	/** Name of the filters and the range of `page`. A new name is a new list. */
	range: string;
	/** Newest page that the poll gave. */
	page: OwnerActivityPage;
	/** True when the detail is a modal dialog above the list. */
	dialog: boolean;
}

/**
 * The list of changes with its range links. While a detail is open, the list keeps the page
 * that showed when the detail opened, so a poll does not move the rows under the owner. A notice
 * then offers the new changes. The notice is the last part of the list and stays at the lower
 * edge of the window, so it moves no row and no link when it comes. Behind a modal dialog the
 * list is inert, so no notice shows there, and the list is current again when the dialog closes.
 */
function Feed(props: FeedProps): JSX.Element {
	const translator = useTranslator();
	const { route, range, page } = props;
	const held = useRef<{ range: string; page: OwnerActivityPage } | null>(null);
	const [, render] = useState(0);
	if (route.seq === undefined) held.current = null;
	else if (held.current === null || held.current.range !== range)
		held.current = { range, page };
	const shown = held.current?.page ?? page;
	const fresh = !props.dialog && shown !== page && !samePage(shown, page);
	const filtered =
		route.client !== undefined ||
		route.folder !== undefined ||
		route.query !== undefined;
	const filters = {
		client: route.client,
		folder: route.folder,
		query: route.query,
	};
	const older: ActivityRoute | null =
		shown.next_before === null
			? null
			: { screen: "activity", ...filters, before: shown.next_before };
	const empty = shown.entries.length === 0;
	// A second detail replaces the first one. The entry keeps what it was: a detail that opened
	// from the list, or a detail of a direct link, which has no list entry behind it.
	const replaces = route.seq !== undefined;
	const opened = replaces ? openedFromList() : true;
	return (
		<div class="vw-wrap">
			{empty ? (
				<p class="vw-empty">
					{translator.t(
						older
							? "activity.range.empty"
							: filtered
								? "activity.empty.filtered"
								: "activity.empty",
					)}
				</p>
			) : (
				<TableArea plain label={translator.t("activity.list")}>
					<table class="vw-table vw-table--stack vw-table--line">
						<thead>
							<tr>
								<th scope="col">{translator.t("activity.column.change")}</th>
								<th scope="col">{translator.t("activity.column.operation")}</th>
								<th scope="col">{translator.t("activity.filter.client")}</th>
								<th scope="col">{translator.t("activity.column.time")}</th>
							</tr>
						</thead>
						<tbody>
							{shown.entries.map((entry) => {
								const selected = entry.seq === route.seq;
								return (
									<tr
										key={entry.seq}
										class={selected ? "is-selected" : undefined}
									>
										<th scope="row" class="vw-cell-head vw-change">
											<span class="vw-cell-main">
												<Link
													route={{ ...route, seq: entry.seq }}
													class="vw-row-link vw-path"
													current={selected ? "true" : undefined}
													row={String(entry.seq)}
													opened={opened}
													replace={replaces}
												>
													<PathName path={entry.path} />
												</Link>
												<PathMark path={entry.path} />
												{entry.from_path === null ? null : (
													<small>
														{`${translator.t("activity.from")}: `}
														<PathName path={entry.from_path} />{" "}
														<PathMark path={entry.from_path} />
													</small>
												)}
											</span>
										</th>
										<td data-label={translator.t("activity.column.operation")}>
											{operationText(translator, entry)}
										</td>
										<td
											// A client without a name shows its ID, which has no place to wrap.
											class={
												entry.client?.name === entry.client?.id &&
												entry.client !== null
													? "vw-who vw-wrap"
													: "vw-who"
											}
											data-label={translator.t("activity.filter.client")}
										>
											{originText(translator, entry)}
										</td>
										<td
											class="vw-when"
											data-label={translator.t("activity.column.time")}
										>
											{formatUtcDateTime(translator, entry.at)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</TableArea>
			)}
			{!empty && older && filtered ? (
				<p class="vw-note">{translator.t("activity.range.short")}</p>
			) : null}
			{shown.floor_reached ? (
				<p class="vw-note">{translator.t("activity.floor")}</p>
			) : null}
			{older || route.before !== undefined ? (
				<p class="vw-pager">
					{route.before !== undefined ? (
						<Link
							route={{ screen: "activity", ...filters }}
							class="vw-btn vw-btn--outline"
						>
							{translator.t("activity.newest")}
						</Link>
					) : null}
					{older ? (
						<Link route={older} class="vw-btn vw-btn--outline">
							{translator.t(empty ? "activity.range.next" : "activity.older")}
						</Link>
					) : null}
				</p>
			) : null}
			{fresh ? (
				<div class="vw-banner vw-fresh" role="status">
					<span class="vw-wrap">{translator.t("activity.fresh")}</span>
					<Button
						class="vw-btn vw-btn--outline vw-push"
						onClick={() => {
							held.current = { range, page };
							render((count) => count + 1);
						}}
					>
						{translator.t("activity.fresh.show")}
					</Button>
				</div>
			) : null}
		</div>
	);
}

/** Find the title of the screen, which gets the focus when no better target exists. */
function screenTitle(): HTMLElement | null {
	return document.querySelector<HTMLElement>("#vw-main h1");
}

/** The activity screen. */
export function ActivityScreen({
	route,
}: {
	route: ActivityRoute;
}): JSX.Element {
	const { api, navigate } = useConsole();
	const translator = useTranslator();
	const asDialog = useMedia(DETAIL_DIALOG_QUERY);
	const { seq } = route;
	const filterKey = `${route.client ?? ""}\n${route.folder ?? ""}\n${route.query ?? ""}`;
	const range = `${filterKey}\n${route.before ?? ""}`;
	// The open change is not in the key: the list does not load again when a detail opens.
	const live = useLive<ActivityData>(
		`activity:${range}`,
		async (signal): Promise<ApiResult<ActivityData>> => {
			const [page, clients] = await Promise.all([
				api.read(
					activityPagePath(route, OWNER_ACTIVITY_DEFAULT_PAGE),
					OwnerActivityPageSchema,
					signal,
				),
				api.read("/clients", ListClientsResultSchema, signal),
			]);
			if (!page.ok) return page;
			return {
				ok: true,
				data: { page: page.data, clients: clients.ok ? clients.data : null },
			};
		},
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
	const title = useId();
	const inspectorTitle = useRef<HTMLHeadingElement>(null);
	/** Change that showed at the last render. `undefined` for a list without a detail. */
	const shownSeq = useRef(seq);
	// Follow the detail beside the list with the focus. A detail that the owner opens gets the
	// focus on its title, so a keyboard or screen reader user is at the detail and hears its
	// name. A detail that closes gives the focus to its row, or to the screen title when the
	// current list no longer has the row. A detail of the first render moves no focus. A dialog
	// does its own focus work.
	useEffect(() => {
		const before = shownSeq.current;
		shownSeq.current = seq;
		if (before === seq || asDialog) return;
		if (seq !== undefined) inspectorTitle.current?.focus();
		else if (before !== undefined) (rowLink(before) ?? screenTitle())?.focus();
	}, [seq, asDialog]);
	const { state } = live;
	const refused =
		state.data === null &&
		state.failure?.kind === "refused" &&
		state.failure.status === 400;
	return (
		<>
			<Heading
				title={translator.t("nav.activity")}
				lead={translator.t("activity.lead")}
				live={live}
			/>
			{/* The form is outside the data area, so a failed read keeps the filters on screen. */}
			<Filters
				key={filterKey}
				route={route}
				choices={clientChoices(translator, state.data, route.client)}
			/>
			{refused ? (
				<p class="vw-notice vw-notice--danger" role="alert">
					{translator.t("activity.filter.refused")}
				</p>
			) : (
				<Loaded live={live}>
					{(data) => {
						const opened =
							seq === undefined
								? null
								: ((detail.result?.ok ? detail.result.data.entry : null) ??
									data.page.entries.find((entry) => entry.seq === seq) ??
									null);
						const body =
							seq === undefined ? null : <DetailBody read={detail} />;
						const fallback = translator.t("activity.detail.title", {
							seq: seq ?? "",
						});
						const name = opened ? <PathName path={opened.path} /> : fallback;
						return (
							<div class={body && !asDialog ? "vw-columns" : undefined}>
								<Feed
									route={route}
									range={range}
									page={data.page}
									dialog={asDialog && seq !== undefined}
								/>
								{body && seq !== undefined ? (
									asDialog ? (
										<Dialog
											title={opened ? safePath(opened.path).text : fallback}
											name={name}
											wide
											onClose={close}
											restore={() => rowLink(seq) ?? screenTitle()}
										>
											{body}
										</Dialog>
									) : (
										<aside
											class="vw-inspector"
											aria-labelledby={title}
											onKeyDown={(event) => {
												if (event.key !== "Escape" || event.defaultPrevented)
													return;
												event.preventDefault();
												close();
											}}
										>
											<div class="vw-between">
												<h2
													id={title}
													ref={inspectorTitle}
													tabIndex={-1}
													class="vw-h3 vw-path vw-focusable"
												>
													{name}
												</h2>
												<button
													type="button"
													class="vw-btn vw-btn--icon"
													aria-label={translator.t("common.close")}
													onClick={close}
												>
													<Icon name="close" />
												</button>
											</div>
											{body}
										</aside>
									)
								) : data.page.entries.length > 0 ? (
									<p class="vw-note vw-only-wide">
										{translator.t("activity.select")}
									</p>
								) : null}
							</div>
						);
					}}
				</Loaded>
			)}
		</>
	);
}
