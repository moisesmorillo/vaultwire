/**
 * Clients screen: the registered clients, and for one client its facts, its grants and the
 * rename, revoke and remove actions. The details are a column beside the list, or a dialog on a
 * narrow window.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { formatCount, formatUtcDateTime } from "@console/format";
import { type Changes, useChanges, useLive, useMedia } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { parseRoute, type Route } from "@console/router";
import {
	Button,
	Chip,
	ConfirmDialog,
	Dialog,
	Facts,
	FailureNotice,
	failureText,
	Heading,
	Icon,
	Link,
	Loaded,
	Skeleton,
	TableArea,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	type OwnerApiClientGrants,
	OwnerApiClientGrantsSchema,
	OwnerApiDoneSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";

/**
 * Media query of the window widths where the client details are a dialog. Up to this width the
 * list and the details are one column, so details below a long list would be off the screen.
 */
const DETAILS_DIALOG_QUERY = "(max-width: 1050px)";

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
	/** Cursor of the client page that `list` holds. */
	listOf: string | undefined;
}

/** Add a cursor to an API path. */
function withCursor(path: string, cursor: string | undefined): string {
	return cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path;
}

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

/** Find the list link of a client, which gets the focus back when its details close. */
function rowLink(clientId: string): HTMLElement | null {
	return (
		Array.from(document.querySelectorAll<HTMLElement>("a[data-row]")).find(
			(link) => link.dataset.row === clientId,
		) ?? null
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
					{ screen: "clients", cursor: props.route.cursor },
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
				<dt>{translator.t("clients.fact.kind")}</dt>
				<dd>{client ? kindText(translator, client.kind) : unknown}</dd>
				<dt>{translator.t("clients.fact.active")}</dt>
				<dd>{client ? formatCount(client.active_grant_count) : unknown}</dd>
				<dt>{translator.t("clients.fact.cleanup")}</dt>
				<dd>{client ? formatCount(client.cleanup_pending_count) : unknown}</dd>
				{client ? (
					<>
						<dt>{translator.t("clients.fact.created")}</dt>
						<dd>{formatUtcDateTime(translator, client.created_at)}</dd>
						<dt>{translator.t("clients.fact.lastSeen")}</dt>
						<dd>
							{client.last_seen_at === null
								? translator.t("common.never")
								: formatUtcDateTime(translator, client.last_seen_at)}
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
				<TableArea label={translator.t("grants.title")}>
					<table class="vw-table vw-table--stack">
						<thead>
							<tr>
								<th scope="col">{translator.t("grants.column.grant")}</th>
								<th scope="col">{translator.t("grants.column.granted")}</th>
								<th scope="col">{translator.t("common.state")}</th>
								<th scope="col">{translator.t("grants.column.cleanup")}</th>
							</tr>
						</thead>
						<tbody>
							{details.grants.map((grant) => (
								<tr key={grant.grant_id}>
									<td
										class="vw-mono"
										data-label={translator.t("grants.column.grant")}
									>
										{grant.grant_id}
									</td>
									<td data-label={translator.t("grants.column.granted")}>
										{formatUtcDateTime(translator, grant.created_at)}
									</td>
									<td data-label={translator.t("common.state")}>
										{grant.revoked ? (
											<Chip>{translator.t("common.revoked")}</Chip>
										) : (
											<Chip tone="success">
												{translator.t("common.active")}
											</Chip>
										)}
									</td>
									<td data-label={translator.t("grants.column.cleanup")}>
										{translator.t(
											grant.cleanup_pending
												? "grants.cleanup.pending"
												: grant.revoked
													? "grants.cleanup.complete"
													: "grants.cleanup.none",
										)}
									</td>
								</tr>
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

/** The clients screen. */
export function ClientsScreen({ route }: { route: ClientsRoute }): JSX.Element {
	const { api, navigate } = useConsole();
	const translator = useTranslator();
	const asDialog = useMedia(DETAILS_DIALOG_QUERY);
	const { clientId } = route;
	const live = useLive<ClientsData>(
		`clients:${route.cursor ?? ""}:${clientId ?? ""}:${route.grantsCursor ?? ""}`,
		async (signal): Promise<ApiResult<ClientsData>> => {
			const [list, details] = await Promise.all([
				api.read(
					withCursor("/clients", route.cursor),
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
					listOf: route.cursor,
				},
			};
		},
		true,
	);
	const changes = useChanges(live, "clients");
	const closeRoute: ClientsRoute = { screen: "clients", cursor: route.cursor };
	/**
	 * Close the details. Details that opened from the list go back to the list entry of the
	 * history, so Back does not open them again. Details from a direct URL replace their entry.
	 */
	const close = () => {
		if ((history.state as { opened?: boolean } | null)?.opened) history.back();
		else navigate(closeRoute, { replace: true });
	};
	const title = useId();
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
					if (data.listOf !== route.cursor) return <Skeleton />;
					const { list } = data;
					const details = data.detailsOf === clientId ? data.details : null;
					const total = (count: (client: OwnerClient) => number) =>
						formatCount(
							list.clients.reduce((sum, client) => sum + count(client), 0),
						);
					const note = translator.t("clients.total.note");
					const open =
						details?.client ??
						list.clients.find((client) => client.client_id === clientId) ??
						null;
					const openName = open ? clientName(open) : (clientId ?? "");
					const body =
						clientId === undefined ? null : details === null ? (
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
						);
					return (
						<>
							<Facts
								label={translator.t("clients.totals")}
								facts={[
									{
										label: translator.t("clients.total.active"),
										value: total((client) => client.active_grant_count),
										note,
									},
									{
										label: translator.t("clients.total.revoked"),
										value: total(
											(client) =>
												client.grant_count - client.active_grant_count,
										),
										note,
									},
									{
										label: translator.t("clients.total.cleanup"),
										value: total((client) => client.cleanup_pending_count),
										note,
									},
								]}
							/>
							<div class={body && !asDialog ? "vw-columns" : undefined}>
								<div class="vw-wrap">
									{list.clients.length === 0 ? (
										<p class="vw-empty">{translator.t("clients.empty")}</p>
									) : (
										<>
											<TableArea plain label={translator.t("clients.title")}>
												<table class="vw-table vw-table--stack">
													<thead>
														<tr>
															<th scope="col">
																{translator.t("clients.column.client")}
															</th>
															<th scope="col">
																{translator.t("clients.column.kind")}
															</th>
															<th scope="col" class="vw-num">
																{translator.t("clients.column.grants")}
															</th>
															<th scope="col">
																{translator.t("common.state")}
															</th>
														</tr>
													</thead>
													<tbody>
														{list.clients.map((client) => {
															const selected = client.client_id === clientId;
															return (
																<tr
																	key={client.client_id}
																	class={selected ? "is-selected" : undefined}
																>
																	<th scope="row" class="vw-cell-head">
																		<span class="vw-cell-main">
																			<Link
																				route={{
																					screen: "clients",
																					clientId: client.client_id,
																					cursor: route.cursor,
																				}}
																				class="vw-row-link"
																				current={selected ? "true" : undefined}
																				row={client.client_id}
																				// Second details replace the first ones and keep what
																				// the entry was: details from the list, or details
																				// of a direct link with no list entry behind them.
																				opened={
																					clientId === undefined ||
																					(
																						history.state as {
																							opened?: boolean;
																						} | null
																					)?.opened === true
																				}
																				replace={clientId !== undefined}
																			>
																				{clientName(client)}
																			</Link>
																			<small>{client.client_id}</small>
																		</span>
																	</th>
																	<td
																		data-label={translator.t(
																			"clients.column.kind",
																		)}
																	>
																		{kindText(translator, client.kind)}
																	</td>
																	<td
																		class="vw-num"
																		data-label={translator.t(
																			"clients.column.grants",
																		)}
																	>
																		{formatCount(client.active_grant_count)}
																	</td>
																	<td data-label={translator.t("common.state")}>
																		<ClientState client={client} />
																	</td>
																</tr>
															);
														})}
													</tbody>
												</table>
											</TableArea>
											<p class="vw-note">{translator.t("clients.footnote")}</p>
										</>
									)}
									{route.cursor || list.next_cursor ? (
										<p class="vw-pager">
											{route.cursor ? (
												<Link
													route={{ screen: "clients" }}
													class="vw-btn vw-btn--outline"
												>
													{translator.t("common.firstPage")}
												</Link>
											) : null}
											{list.next_cursor ? (
												<Link
													route={{
														screen: "clients",
														cursor: list.next_cursor,
													}}
													class="vw-btn vw-btn--outline"
												>
													{translator.t("common.nextPage")}
												</Link>
											) : null}
										</p>
									) : null}
								</div>
								{body && clientId !== undefined ? (
									asDialog ? (
										<Dialog
											title={openName}
											wide
											onClose={close}
											restore={() => rowLink(clientId)}
										>
											{body}
										</Dialog>
									) : (
										<aside class="vw-inspector" aria-labelledby={title}>
											<div class="vw-between">
												<h2 id={title} class="vw-h3 vw-wrap">
													{open || details === null
														? openName
														: translator.t("clients.unknown")}
												</h2>
												<button
													type="button"
													class="vw-btn vw-btn--icon"
													aria-label={translator.t("common.close")}
													onClick={() => {
														const row = rowLink(clientId);
														close();
														row?.focus();
													}}
												>
													<Icon name="close" />
												</button>
											</div>
											{body}
										</aside>
									)
								) : list.clients.length > 0 && clientId === undefined ? (
									<p class="vw-note vw-only-wide">
										{translator.t("clients.select")}
									</p>
								) : null}
							</div>
						</>
					);
				}}
			</Loaded>
		</>
	);
}
