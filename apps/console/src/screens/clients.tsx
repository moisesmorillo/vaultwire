/**
 * Clients screen: the registered clients, and for one client its facts, its grants and the
 * rename, revoke and remove actions. The details open in a modal window above the list: a wide
 * window in the center of a desktop, and the full screen of a phone.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { formatCompact, formatDateTime, formatInteger } from "@console/format";
import { type Changes, useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { parseRoute, type Route, rowsOf } from "@console/router";
import {
	Age,
	Button,
	Chip,
	ConfirmDialog,
	Dialog,
	FailureNotice,
	failureText,
	findRow,
	Heading,
	Icon,
	Link,
	Loaded,
	Metrics,
	Pager,
	Row,
	Skeleton,
	screenTitle,
	TableArea,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	type OwnerApiClientGrants,
	OwnerApiClientGrantsSchema,
	OwnerApiDoneSchema,
} from "@vaultwire/protocol";
import { clientIcon } from "@vaultwire/ui";
import type { JSX } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";

/** Give the id of the client whose details the URL shows now. `null` when it shows none. */
function openClientId(): string | null {
	const route = parseRoute(location.pathname, location.search);
	return route.screen === "clients" ? (route.clientId ?? null) : null;
}

/** One registered client of the API. */
type OwnerClient = ListClientsResult["clients"][number];

/** Route of the clients screen. */
type ClientsRoute = Extract<Route, { screen: "clients" }>;

/** Data of the screen: one client page, and the grant page of the open client. */
interface ClientsData {
	/** One page of registered clients. */
	list: ListClientsResult;
	/** Grant page of the open client. `null` when no client is open. */
	details: OwnerApiClientGrants | null;
	/** Id of the client that `details` belongs to. */
	detailsOf: string | undefined;
	/** Cursor and row count of the client page that `list` holds. */
	listOf: string;
}

/** Add a cursor to an API path. */
function withCursor(path: string, cursor: string | undefined): string {
	return cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path;
}

/** Give the API path of one client page of `limit` rows that starts at `cursor`. */
function clientPagePath(limit: number, cursor: string | undefined): string {
	const query = new URLSearchParams({ limit: String(limit) });
	if (cursor !== undefined) query.set("cursor", cursor);
	return `/clients?${query}`;
}

/** Cursor of the first client page. A route to that page has no cursor. */
const FIRST_PAGE = "v1:0";

/** Text of a client kind. A client without a kind shows as unknown. */
export function kindText(
	translator: Translator,
	kind: OwnerClient["kind"],
): string {
	return translator.t(kind ? `kind.${kind}` : "common.unknown");
}

/** Name that the owner reads for a client: its name, or its id when the name is empty. */
export function clientName(client: {
	name: string;
	client_id: string;
}): string {
	return client.name.trim() || client.client_id;
}

/** State chip of a client row, from its grant counts. */
function ClientState({ client }: { client: OwnerClient }): JSX.Element {
	const translator = useTranslator();
	if (client.grant_count === 0)
		return <Chip>{translator.t("clients.state.none")}</Chip>;
	return client.active_grant_count > 0 ? (
		<Chip tone="success">{translator.t("common.active")}</Chip>
	) : (
		<Chip>{translator.t("common.revoked")}</Chip>
	);
}

/** Properties of the client details. */
interface DetailsProps {
	/** Id of the open client, from the URL. */
	clientId: string;
	/** Grant page and client record. */
	details: OwnerApiClientGrants;
	/** Route of the screen, for the grant page links. */
	route: ClientsRoute;
	/** Changes of this client. */
	changes: Changes;
	/** Load the screen data again. */
	refresh(): Promise<unknown>;
	/** Give the newest record of this client, also before the screen rendered it. */
	current(): OwnerApiClientGrants["client"];
	/** Give the name that the owner reads for the client `id`: its name, or the id. */
	nameOf(id: string): string;
}

/**
 * Refusal codes that say that the client of a change is not the client that the owner read. The
 * confirmation or the form then has no object, so it ends and the screen reads the client again.
 */
const CLIENT_MOVED: readonly string[] = ["client_changed", "client_not_found"];

/** Give the client id of a change id of this screen, which is `<change>:<client id>`. */
function changedClient(changeId: string): string {
	return changeId.slice(changeId.indexOf(":") + 1);
}

/** A client change that waits for the confirmation of the owner, with the facts that it read. */
interface Review {
	/** The change to confirm. */
	step: "revoke" | "remove";
	/** Id of the client that the owner decided about. */
	clientId: string;
	/** Name of the client when the dialog opened. The dialog shows this name. */
	name: string;
	/**
	 * Generation of the client when the dialog opened. The change sends it, and the server
	 * refuses the change when the client has another generation.
	 */
	generation: number;
}

/** Facts, actions and grants of one client. */
function ClientDetails(props: DetailsProps): JSX.Element {
	const { api, navigate, notify } = useConsole();
	const translator = useTranslator();
	const { details, changes, clientId } = props;
	const client = details.client;
	const name = client ? clientName(client) : clientId;
	const [renaming, setRenaming] = useState(false);
	const [draft, setDraft] = useState("");
	const [review, setReview] = useState<Review | null>(null);
	const confirm = review?.step ?? null;
	/** Open a confirmation of `step` with the facts of the client that shows now. */
	const openReview = (step: Review["step"]) => {
		if (client)
			setReview({ step, clientId, name, generation: client.generation });
	};
	const nameField = useId();
	const base = `/clients/${encodeURIComponent(clientId)}`;
	const { busy } = changes;
	const shown = useRef(true);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
		};
	}, []);
	// The changes belong to the screen, so a failure of one client must not show under another.
	const failure = changes.failed?.id.endsWith(`:${clientId}`)
		? changes.failed.failure
		: null;
	const running = (id: string) => changes.pending === `${id}:${clientId}`;
	// One change runs for the screen. A change of another client blocks the actions of this
	// one, so the details say which client it is.
	const otherPending =
		changes.pending !== null && changedClient(changes.pending) !== clientId
			? changedClient(changes.pending)
			: null;
	const otherDoubt =
		changes.pending === null &&
		changes.unverified &&
		changes.failed &&
		changedClient(changes.failed.id) !== clientId
			? changedClient(changes.failed.id)
			: null;
	const other = otherPending ?? otherDoubt;
	const otherNotice = other === null ? undefined : `${nameField}-other`;

	/**
	 * Run one client change, then show its result in fresh data. The request can end after the
	 * owner left this client or this screen. The result then changes no route and no view of
	 * another client: the status message names the client instead.
	 */
	const change = async (
		id: "rename" | "revoke" | "remove",
		body: unknown,
		done: string,
	) => {
		const result = await changes.run(`${id}:${clientId}`, () =>
			api.change(`${base}/${id}`, body, OwnerApiDoneSchema),
		);
		if (!result) return;
		const here = shown.current && openClientId() === clientId;
		if (!result.ok) {
			const moved =
				result.failure.kind === "refused" &&
				CLIENT_MOVED.includes(result.failure.code);
			if (!here)
				notify(
					translator.t("clients.late.failed", {
						name,
						reason: failureText(translator, result.failure),
					}),
				);
			else if (moved) {
				// The failure then shows in the details, with the current facts below it.
				setReview(null);
				setRenaming(false);
			}
			if (moved) await props.refresh();
			return;
		}
		notify(here ? done : translator.t("clients.late.done", { name, done }));
		if (here) {
			setReview(null);
			setRenaming(false);
			if (id === "remove")
				navigate(
					{
						screen: "clients",
						cursor: props.route.cursor,
						size: props.route.size,
					},
					{ replace: true },
				);
		}
		await props.refresh();
	};

	const canRemove =
		client !== null && client.generation > 0 && client.active_grant_count === 0;
	const removeBlocked = client !== null && client.cleanup_pending_count > 0;
	const unknown = translator.t("common.unknown");
	// A removal needs a client without live grants and without cleanup debt. When that is no
	// longer true, an open confirmation shows facts that changed.
	const removalMoved = confirm === "remove" && (!canRemove || removeBlocked);
	// The owner decided about one client, with one name, at one generation. The same client id
	// can come back with another name or another generation. The decision then has no object.
	const reviewMoved =
		review !== null &&
		!running(review.step) &&
		(client === null ||
			review.clientId !== clientId ||
			review.name !== name ||
			review.generation !== client.generation);
	return (
		<>
			{client ? null : (
				<p class="vw-notice">{translator.t("clients.unknown.body")}</p>
			)}
			<dl class="vw-pairs">
				<dt>{translator.t("clients.fact.id")}</dt>
				<dd class="vw-mono">{clientId}</dd>
				<dt>{translator.t("clients.column.kind")}</dt>
				<dd>{client ? kindText(translator, client.kind) : unknown}</dd>
				<dt>{translator.t("clients.total.active")}</dt>
				<dd>
					{client
						? formatInteger(translator, client.active_grant_count)
						: unknown}
				</dd>
				<dt>{translator.t("clients.total.cleanup")}</dt>
				<dd>
					{client
						? formatInteger(translator, client.cleanup_pending_count)
						: unknown}
				</dd>
				{client ? (
					<>
						<dt>{translator.t("clients.fact.created")}</dt>
						<dd>
							<Age at={client.created_at} />
						</dd>
						<dt>{translator.t("clients.fact.lastSeen")}</dt>
						<dd>
							<Age
								at={client.last_seen_at}
								absent={translator.t("common.never")}
							/>
						</dd>
					</>
				) : null}
			</dl>
			{client && client.cleanup_pending_count > 0 ? (
				<p class="vw-notice vw-notice--warning">
					{translator.t("clients.revoke.retry")}
				</p>
			) : null}
			{confirm === null ? (
				<FailureNotice failure={failure} unverified={changes.unverified} />
			) : null}
			{other !== null ? (
				<p class="vw-notice" role="status" id={otherNotice}>
					{translator.t(
						otherPending !== null
							? "clients.busy.running"
							: "clients.busy.unverified",
						{ name: props.nameOf(other) },
					)}
				</p>
			) : null}
			{renaming ? (
				<form
					class="vw-form"
					onSubmit={(event) => {
						event.preventDefault();
						void change(
							"rename",
							{ name: draft.trim() },
							translator.t("clients.rename.done"),
						);
					}}
				>
					<label class="vw-field" for={nameField}>
						<span>{translator.t("clients.rename.label")}</span>
						<input
							id={nameField}
							class="vw-input"
							name="name"
							maxLength={80}
							required
							autocomplete="off"
							value={draft}
							onInput={(event) => setDraft(event.currentTarget.value)}
						/>
					</label>
					<div class="vw-actions vw-actions--start">
						<Button
							type="submit"
							class="vw-btn vw-btn--primary"
							blocked={busy}
							aria-describedby={otherNotice}
						>
							{running("rename")
								? translator.t("common.working")
								: translator.t("clients.rename.save")}
						</Button>
						<button
							type="button"
							class="vw-btn vw-btn--outline"
							onClick={() => {
								setRenaming(false);
								changes.clear();
							}}
						>
							{translator.t("common.cancel")}
						</button>
					</div>
				</form>
			) : (
				<div class="vw-actions vw-actions--start">
					<Button
						class="vw-btn vw-btn--outline"
						blocked={busy}
						aria-describedby={otherNotice}
						onClick={() => {
							setDraft(client?.name ?? "");
							changes.clear();
							setRenaming(true);
						}}
					>
						{translator.t("clients.rename")}
					</Button>
					<Button
						class="vw-btn vw-btn--danger"
						blocked={busy || client === null}
						aria-describedby={otherNotice}
						onClick={() => {
							changes.clear();
							openReview("revoke");
						}}
					>
						{translator.t("clients.revoke")}
					</Button>
					{canRemove ? (
						<Button
							class="vw-btn vw-btn--danger"
							blocked={busy || removeBlocked}
							aria-describedby={
								removeBlocked ? `${nameField}-blocked` : otherNotice
							}
							onClick={() => {
								changes.clear();
								openReview("remove");
							}}
						>
							{translator.t("clients.remove")}
						</Button>
					) : null}
				</div>
			)}
			{canRemove && removeBlocked ? (
				<p class="vw-muted" id={`${nameField}-blocked`}>
					{translator.t("clients.remove.blocked")}
				</p>
			) : null}
			<h3 class="vw-h3 vw-subhead">{translator.t("grants.title")}</h3>
			{details.grants.length === 0 ? (
				<p class="vw-empty">{translator.t("grants.empty")}</p>
			) : (
				<TableArea plain label={translator.t("grants.title")}>
					<table class="vw-table vw-table--rows vw-table--plain">
						<thead>
							<tr>
								<th scope="col">{translator.t("grants.column.grant")}</th>
								<th scope="col">{translator.t("grants.column.granted")}</th>
								<th scope="col">{translator.t("grants.column.cleanup")}</th>
								<th scope="col" class="vw-cell-end">
									{translator.t("common.state")}
								</th>
							</tr>
						</thead>
						<tbody>
							{details.grants.map((grant) => (
								<Row key={grant.grant_id} id={`grant:${grant.grant_id}`}>
									<th scope="row" class="vw-cell-head">
										<span class="vw-fact--id">{grant.grant_id}</span>
									</th>
									<td class="vw-fact">
										<span class="vw-cell-label">
											{`${translator.t("grants.column.granted")}: `}
										</span>
										{formatDateTime(translator, grant.created_at)}
									</td>
									<td class="vw-fact">
										<span class="vw-cell-label">
											{`${translator.t("grants.column.cleanup")}: `}
										</span>
										{translator.t(
											grant.cleanup_pending
												? "grants.cleanup.pending"
												: grant.revoked
													? "grants.cleanup.complete"
													: "grants.cleanup.none",
										)}
									</td>
									<td class="vw-cell-end">
										<span class="vw-cell-label">
											{`${translator.t("common.state")}: `}
										</span>
										{grant.revoked ? (
											<Chip>{translator.t("common.revoked")}</Chip>
										) : (
											<Chip tone="success">
												{translator.t("common.active")}
											</Chip>
										)}
									</td>
								</Row>
							))}
						</tbody>
					</table>
				</TableArea>
			)}
			{details.next_cursor ? (
				<p class="vw-pager">
					<Link
						route={{ ...props.route, grantsCursor: details.next_cursor }}
						class="vw-btn vw-btn--outline"
						replace
						opened={
							(history.state as { opened?: boolean } | null)?.opened === true
						}
					>
						{translator.t("common.nextPage")}
					</Link>
				</p>
			) : null}
			{review && confirm ? (
				<ConfirmDialog
					title={translator.t(`clients.${confirm}.title`, {
						name: review.name,
					})}
					body={translator.t(`clients.${confirm}.body`)}
					confirm={translator.t(`clients.${confirm}.confirm`)}
					pending={running(confirm)}
					failure={failure}
					unverified={changes.unverified}
					invalid={
						reviewMoved
							? translator.t("clients.review.changed")
							: removalMoved
								? translator.t("clients.remove.changed")
								: undefined
					}
					onClose={() => {
						setReview(null);
						changes.clear();
					}}
					onConfirm={() => {
						// The newest data can be ahead of the render that the owner saw.
						const now = props.current();
						if (
							!now ||
							clientName(now) !== review.name ||
							now.generation !== review.generation
						)
							return;
						void change(
							confirm,
							{ generation: review.generation },
							translator.t(`clients.${confirm}.done`),
						);
					}}
				/>
			) : null}
		</>
	);
}

/** Fewest characters of a short client id. */
const SHORT_ID_SIZE = 6;

/**
 * Give a short id for each client whose name occurs more than one time in the page. The short
 * id is the end of the client id, with as many characters as tell the clients of one name
 * apart, and not fewer than {@link SHORT_ID_SIZE}. A client with a name of its own gets none.
 */
export function shortIds(
	clients: readonly OwnerClient[],
): ReadonlyMap<string, string> {
	const groups = new Map<string, string[]>();
	for (const client of clients) {
		const name = clientName(client);
		groups.set(name, [...(groups.get(name) ?? []), client.client_id]);
	}
	const short = new Map<string, string>();
	for (const ids of groups.values()) {
		if (ids.length < 2) continue;
		const longest = Math.max(...ids.map((id) => id.length));
		let size = SHORT_ID_SIZE;
		while (
			size < longest &&
			new Set(ids.map((id) => id.slice(-size))).size < ids.length
		)
			size += 1;
		for (const id of ids)
			short.set(id, id.length > size ? `…${id.slice(-size)}` : id);
	}
	return short;
}

/** The clients screen. */
export function ClientsScreen({ route }: { route: ClientsRoute }): JSX.Element {
	const { api, navigate } = useConsole();
	const translator = useTranslator();
	const { clientId } = route;
	const size = rowsOf(route);
	const listKey = `${size}:${route.cursor ?? ""}`;
	const live = useLive<ClientsData>(
		`clients:${listKey}:${clientId ?? ""}:${route.grantsCursor ?? ""}`,
		async (signal): Promise<ApiResult<ClientsData>> => {
			const [list, details] = await Promise.all([
				api.read(
					clientPagePath(size, route.cursor),
					ListClientsResultSchema,
					signal,
				),
				clientId === undefined
					? null
					: api.read(
							withCursor(
								`/clients/${encodeURIComponent(clientId)}/grants`,
								route.grantsCursor,
							),
							OwnerApiClientGrantsSchema,
							signal,
						),
			]);
			if (!list.ok) return list;
			if (details && !details.ok) return details;
			return {
				ok: true,
				data: {
					list: list.data,
					details: details?.data ?? null,
					detailsOf: clientId,
					listOf: listKey,
				},
			};
		},
		true,
	);
	const changes = useChanges(live, "clients");
	const listRoute: ClientsRoute = {
		screen: "clients",
		cursor: route.cursor,
		size: route.size,
	};
	/**
	 * Close the details. Details that opened from the list go back to the list entry of the
	 * history, so Back does not open them again. Details from a direct URL replace their entry.
	 */
	const close = () => {
		if ((history.state as { opened?: boolean } | null)?.opened) history.back();
		else navigate(listRoute, { replace: true });
	};
	return (
		<>
			<Heading
				title={translator.t("clients.title")}
				lead={translator.t("clients.lead")}
				live={live}
			/>
			<Loaded live={live}>
				{(data) => {
					// With kept data, the list or the details can belong to the earlier URL.
					if (data.listOf !== listKey) return <Skeleton />;
					const { list } = data;
					const details = data.detailsOf === clientId ? data.details : null;
					const total = (count: (client: OwnerClient) => number) =>
						formatCompact(
							translator,
							list.clients.reduce((sum, client) => sum + count(client), 0),
						);
					const open =
						details?.client ??
						list.clients.find((client) => client.client_id === clientId) ??
						null;
					const openName = open ? clientName(open) : (clientId ?? "");
					// Second details replace the first ones and keep what the entry was: details
					// from the list, or details of a direct link with no list entry behind them.
					const opened =
						clientId === undefined ||
						(history.state as { opened?: boolean } | null)?.opened === true;
					const replace = clientId !== undefined;
					const short = shortIds(list.clients);
					const previous = list.previous_cursor ?? null;
					const previousRoute: ClientsRoute | null =
						previous !== null
							? {
									screen: "clients",
									size: route.size,
									cursor: previous === FIRST_PAGE ? undefined : previous,
								}
							: route.cursor !== undefined
								? { screen: "clients", size: route.size }
								: null;
					return (
						<>
							<Metrics
								label={translator.t("common.pageTotals")}
								metrics={[
									{
										label: translator.t("clients.total.active"),
										short: translator.t("clients.total.active.short"),
										value: total((client) => client.active_grant_count),
										help: translator.t("clients.help.active"),
									},
									{
										label: translator.t("clients.total.revoked"),
										short: translator.t("clients.total.revoked.short"),
										value: total(
											(client) =>
												client.grant_count - client.active_grant_count,
										),
										help: translator.t("clients.help.revoked"),
									},
									{
										label: translator.t("clients.total.cleanup"),
										short: translator.t("clients.total.cleanup.short"),
										value: total((client) => client.cleanup_pending_count),
										help: translator.t("clients.help.cleanup"),
									},
								]}
							/>
							<p class="vw-note">{translator.t("common.pageTotals")}</p>
							{list.clients.length === 0 ? (
								<p class="vw-empty">{translator.t("clients.empty")}</p>
							) : (
								<>
									<TableArea plain label={translator.t("clients.title")}>
										<table class="vw-table vw-table--rows">
											<thead>
												<tr>
													<th scope="col">
														{translator.t("clients.column.client")}
													</th>
													<th scope="col">
														{translator.t("clients.column.kind")}
													</th>
													<th scope="col" class="vw-num">
														{translator.t("clients.total.active")}
													</th>
													<th scope="col" class="vw-cell-end">
														{translator.t("common.state")}
													</th>
												</tr>
											</thead>
											<tbody>
												{list.clients.map((client) => {
													const selected = client.client_id === clientId;
													const detail: ClientsRoute = {
														...listRoute,
														clientId: client.client_id,
													};
													return (
														<Row
															key={client.client_id}
															id={client.client_id}
															selected={selected}
															onOpen={() =>
																navigate(detail, { opened, replace })
															}
														>
															<th scope="row" class="vw-cell-head">
																<span class="vw-cell-title">
																	<Icon name={clientIcon(client)} />
																	<span class="vw-cell-main">
																		<Link
																			route={detail}
																			class="vw-row-link"
																			current={selected ? "true" : undefined}
																			skipTab
																			opened={opened}
																			replace={replace}
																		>
																			{clientName(client)}
																		</Link>
																		{/* The name is the id when the client has no name. */}
																		{clientName(client) ===
																		client.client_id ? null : (
																			<small class="vw-only-desk">
																				{client.client_id}
																			</small>
																		)}
																	</span>
																</span>
															</th>
															<td class="vw-fact">
																<span class="vw-cell-label">
																	{`${translator.t("clients.column.kind")}: `}
																</span>
																{kindText(translator, client.kind)}
																{/* On a phone the id tells two clients with one name apart. */}
																{short.has(client.client_id) ? (
																	<span class="vw-only-phone vw-fact-id">
																		{short.get(client.client_id)}
																	</span>
																) : null}
															</td>
															<td class="vw-fact vw-num">
																<span class="vw-only-desk">
																	{formatInteger(
																		translator,
																		client.active_grant_count,
																	)}
																</span>
																<span class="vw-only-phone">
																	{translator.plural(
																		"clients.row.grants",
																		client.active_grant_count,
																		{
																			count: formatInteger(
																				translator,
																				client.active_grant_count,
																			),
																		},
																	)}
																</span>
															</td>
															<td class="vw-cell-end">
																<span class="vw-cell-label">
																	{`${translator.t("common.state")}: `}
																</span>
																<ClientState client={client} />
															</td>
														</Row>
													);
												})}
											</tbody>
										</table>
									</TableArea>
									<p class="vw-note">{translator.t("clients.footnote")}</p>
								</>
							)}
							{previousRoute || list.next_cursor || route.size ? (
								<Pager
									previous={previousRoute}
									next={
										list.next_cursor
											? {
													screen: "clients",
													size: route.size,
													cursor: list.next_cursor,
												}
											: null
									}
									size={size}
									resize={(next) => ({ screen: "clients", size: next })}
								/>
							) : null}
							{clientId !== undefined ? (
								<Dialog
									title={
										open || details === null
											? openName
											: translator.t("clients.unknown")
									}
									detail
									icon={open ? clientIcon(open) : "key"}
									onClose={close}
									restore={() => findRow(clientId) ?? screenTitle()}
								>
									{details === null ? (
										<Skeleton />
									) : (
										<ClientDetails
											key={clientId}
											clientId={clientId}
											details={details}
											route={route}
											changes={changes}
											refresh={live.refresh}
											nameOf={(id) => {
												const listed = list.clients.find(
													(item) => item.client_id === id,
												);
												return listed ? clientName(listed) : id;
											}}
											current={() => {
												const newest = live.peek().data;
												return newest?.detailsOf === clientId
													? (newest.details?.client ?? null)
													: null;
											}}
										/>
									)}
								</Dialog>
							) : null}
						</>
					);
				}}
			</Loaded>
		</>
	);
}
