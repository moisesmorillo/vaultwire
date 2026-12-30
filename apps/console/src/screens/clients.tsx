/**
 * Clients screen: the registered clients, and for one client its facts, its grants and the
 * rename, revoke and remove actions. The details are a column beside the list, or a dialog on a
 * narrow window.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { formatCount, formatUtcDateTime } from "@console/format";
import { type Changes, useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import type { Route } from "@console/router";
import {
	Chip,
	ConfirmDialog,
	Dialog,
	Facts,
	FailureNotice,
	Heading,
	Icon,
	Link,
	Loaded,
	Skeleton,
} from "@console/ui";
import type {
	ListClientsResult,
	OwnerApiClientGrants,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useEffect, useId, useState } from "preact/hooks";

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
	refresh(): Promise<void>;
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
	const [confirm, setConfirm] = useState<"revoke" | "remove" | null>(null);
	const nameField = useId();
	const base = `/clients/${encodeURIComponent(clientId)}`;
	const busy = changes.pending !== null;

	/** Run one client change, then show its result in fresh data. */
	const change = async (
		id: "rename" | "revoke" | "remove",
		body: unknown,
		done: string,
	) => {
		const result = await changes.run(id, () =>
			api.change<{ ok: true }>(`${base}/${id}`, body),
		);
		if (!result?.ok) return;
		setConfirm(null);
		setRenaming(false);
		notify(done);
		if (id === "remove")
			navigate({ screen: "clients", cursor: props.route.cursor });
		await props.refresh();
	};

	const canRemove =
		client !== null && client.generation > 0 && client.active_grant_count === 0;
	const removeBlocked = client !== null && client.cleanup_pending_count > 0;
	const unknown = translator.t("common.unknown");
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
				<FailureNotice failure={changes.failed?.failure ?? null} />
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
						<button
							type="submit"
							class="vw-btn vw-btn--primary"
							disabled={busy}
						>
							{changes.pending === "rename"
								? translator.t("common.working")
								: translator.t("clients.rename.save")}
						</button>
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
					<button
						type="button"
						class="vw-btn vw-btn--outline"
						disabled={busy}
						onClick={() => {
							setDraft(client?.name ?? "");
							changes.clear();
							setRenaming(true);
						}}
					>
						{translator.t("clients.rename")}
					</button>
					<button
						type="button"
						class="vw-btn vw-btn--danger"
						disabled={busy}
						onClick={() => {
							changes.clear();
							setConfirm("revoke");
						}}
					>
						{translator.t("clients.revoke")}
					</button>
					{canRemove ? (
						<button
							type="button"
							class="vw-btn vw-btn--danger"
							disabled={busy || removeBlocked}
							aria-describedby={
								removeBlocked ? `${nameField}-blocked` : undefined
							}
							onClick={() => {
								changes.clear();
								setConfirm("remove");
							}}
						>
							{translator.t("clients.remove")}
						</button>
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
				<div class="vw-table-wrap">
					<table class="vw-table">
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
									<td class="vw-mono">{grant.grant_id}</td>
									<td>{formatUtcDateTime(translator, grant.created_at)}</td>
									<td>
										{grant.revoked ? (
											<Chip>{translator.t("common.revoked")}</Chip>
										) : (
											<Chip tone="success">
												{translator.t("common.active")}
											</Chip>
										)}
									</td>
									<td>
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
				</div>
			)}
			{details.next_cursor ? (
				<p class="vw-pager">
					<Link
						route={{ ...props.route, grantsCursor: details.next_cursor }}
						class="vw-btn vw-btn--outline"
					>
						{translator.t("common.nextPage")}
					</Link>
				</p>
			) : null}
			{confirm ? (
				<ConfirmDialog
					title={translator.t(`clients.${confirm}.title`, { name })}
					body={translator.t(`clients.${confirm}.body`)}
					confirm={translator.t(`clients.${confirm}.confirm`)}
					pending={changes.pending === confirm}
					failure={changes.failed?.failure ?? null}
					onClose={() => {
						setConfirm(null);
						changes.clear();
					}}
					onConfirm={() =>
						void change(confirm, {}, translator.t(`clients.${confirm}.done`))
					}
				/>
			) : null}
		</>
	);
}

/** The clients screen. */
export function ClientsScreen({ route }: { route: ClientsRoute }): JSX.Element {
	const { api, navigate, narrow } = useConsole();
	const translator = useTranslator();
	const changes = useChanges();
	const { clientId } = route;
	const live = useLive<ClientsData>(
		`clients:${route.cursor ?? ""}:${clientId ?? ""}:${route.grantsCursor ?? ""}`,
		async (): Promise<ApiResult<ClientsData>> => {
			const [list, details] = await Promise.all([
				api.read<ListClientsResult>(withCursor("/clients", route.cursor)),
				clientId === undefined
					? null
					: api.read<OwnerApiClientGrants>(
							withCursor(
								`/clients/${encodeURIComponent(clientId)}/grants`,
								route.grantsCursor,
							),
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
	const clearChanges = changes.clear;
	// A failure belongs to the client that was open when it happened.
	useEffect(() => {
		if (clientId !== undefined) clearChanges();
	}, [clientId, clearChanges]);
	const closeRoute: ClientsRoute = { screen: "clients", cursor: route.cursor };
	const close = () => navigate(closeRoute, { replace: true });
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
							<div class={body && !narrow ? "vw-columns" : undefined}>
								<div class="vw-wrap">
									{list.clients.length === 0 ? (
										<p class="vw-empty">{translator.t("clients.empty")}</p>
									) : (
										<>
											<div class="vw-table-wrap vw-table-wrap--plain">
												<table class="vw-table">
													<thead>
														<tr>
															<th scope="col">
																{translator.t("clients.column.client")}
															</th>
															<th scope="col" class="vw-hide-narrow">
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
																			>
																				{clientName(client)}
																			</Link>
																			<small>{client.client_id}</small>
																		</span>
																	</th>
																	<td class="vw-hide-narrow">
																		{kindText(translator, client.kind)}
																	</td>
																	<td class="vw-num">
																		{formatCount(client.active_grant_count)}
																	</td>
																	<td>
																		<ClientState client={client} />
																	</td>
																</tr>
															);
														})}
													</tbody>
												</table>
											</div>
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
									narrow ? (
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
												<Link
													route={closeRoute}
													class="vw-btn vw-btn--icon"
													label={translator.t("common.close")}
													onGo={() => rowLink(clientId)?.focus()}
												>
													<Icon name="close" />
												</Link>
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
