import type {
	AdmissionCompletion,
	AdmissionFinishResult,
	AuthorizationContext,
	FileFailure,
	McpHistoryResult,
	McpListNotesResult,
	McpQueryNotesInput,
	McpQueryNotesResult,
	McpReadNoteInput,
	McpReadNoteResult,
	McpReadNotesInput,
	McpReadNotesItemResult,
	McpReadNotesResult,
	McpReadSectionInput,
	McpReadSectionResult,
	McpSearchNotesResult,
	MetadataManifestRow,
	SearchRequest,
} from "@vaultwire/protocol";
import {
	classifyFilePath,
	EMPTY_PAYLOAD_HASH,
	encodeFileFailure,
	formatObsidianUri,
	NOTE_QUERY_LIMITS,
	normalizePath,
} from "@vaultwire/protocol";
import type { AttachmentTransferGateway } from "@worker/application/attachment-transfers";
import type { BlobContentStore } from "@worker/application/blobs";
import { requestsGuideToken } from "@worker/application/folder-guides";
import type { HistoryVaultGateway } from "@worker/application/history";
import {
	bodyReadWindow,
	FRONTMATTER_LOOKAHEAD_UNITS,
	FRONTMATTER_PREFIX_UNITS,
	findMarkdownSection,
	frontmatterBodyOffset,
} from "@worker/application/markdown-sections";
import { McpListResultBudget } from "@worker/application/mcp-list-budget";
import {
	jsonStringBytes,
	type NoteQueryVaultGateway,
	readNoteQuery,
	utf8Length,
} from "@worker/application/note-query";
import { compilePathGlob } from "@worker/application/path-glob";
import { ReadAborted } from "@worker/application/read-demand";
import type { LazyReadSession } from "@worker/application/reads";
import {
	openHistoryRead,
	openManifestRead,
	type ReadAdmissionSettlement,
	ReadBatchFailure,
	type ReadOutcome,
	type ReadVaultGateway,
	settleReadAdmission,
} from "@worker/application/reads";
import type { SearchVaultGateway } from "@worker/application/search";
import { readSearch } from "@worker/application/search";
import type { TextVaultGateway } from "@worker/application/text-files";
import {
	unexpectedFailure,
	VaultOverloaded,
} from "@worker/application/vault-overload";

/** Bound manifest traversal to a safe integer while retaining only bounded batches. */
const MCP_MANIFEST_SCAN_LIMIT = Number.MAX_SAFE_INTEGER;

/**
 * Gateways required to map MCP tools to the existing durable operations, including the signed
 * attachment transfer grants.
 */
export type McpNotesGateway = TextVaultGateway &
	HistoryVaultGateway &
	ReadVaultGateway &
	SearchVaultGateway &
	NoteQueryVaultGateway &
	AttachmentTransferGateway;

/** Durable read authority transferred to the MCP response producer. */
export interface McpReadOwner {
	/** Known application completion, or uncertain work that must keep its deadline. */
	readonly completion: AdmissionCompletion;
	/** Show that source preparation ended before the response owner starts. */
	readonly sourceComplete?: boolean;
	/** Cancel and join any started read work before owner settlement. */
	cancel(): Promise<void>;
	/** Settle after response EOF or cancellation cleanup. */
	finish(completion: AdmissionCompletion): Promise<AdmissionFinishResult>;
}

/**
 * One bounded MCP read result or canonical application failure with optional authority.
 * `frontmatter_too_large`: an `exclude_frontmatter` read whose frontmatter does not end in the
 * first 65,536 UTF-16 units.
 */
export type McpReadOutcome<T extends object> =
	| { ok: true; epoch: string; value: T; owner?: McpReadOwner }
	| {
			ok: false;
			failure:
				| FileFailure
				| { kind: "result_too_large" }
				| { kind: "frontmatter_too_large" }
				| { kind: "internal_error" };
			owner?: McpReadOwner;
	  };

/** Current epoch or the authoritative scope and revocation failure. */
export type McpEpochOutcome =
	| { ok: true; epoch: string }
	| { ok: false; failure: FileFailure };

/**
 * Build a path-only bridge URL from the configured canonical Worker origin.
 * Returns no URL when `include` is false, the origin is missing or not a bare HTTPS origin, or
 * the path is not bridge-eligible.
 */
export function noteBridgeUrl(
	path: string,
	origin: string | undefined,
	include: boolean,
): { url?: string } {
	if (!include || !origin) return {};
	const canonicalPath = normalizePath(path);
	if (formatObsidianUri(canonicalPath) === undefined) return {};
	try {
		const parsedOrigin = new URL(origin);
		if (
			parsedOrigin.protocol !== "https:" ||
			parsedOrigin.origin !== origin ||
			parsedOrigin.pathname !== "/" ||
			parsedOrigin.username ||
			parsedOrigin.password ||
			parsedOrigin.search ||
			parsedOrigin.hash
		)
			return {};
	} catch {
		return {};
	}
	return { url: `${origin}/open#file=${encodeURIComponent(canonicalPath)}` };
}

/** Check scope and authoritative revocation before returning the current epoch. */
export async function currentMcpEpoch(
	gateway: Pick<TextVaultGateway, "getCurrentEpoch">,
	identity: AuthorizationContext,
): Promise<McpEpochOutcome> {
	const operation = identity.scopes.includes("vault:read")
		? "read"
		: identity.scopes.includes("vault:write")
			? "put"
			: "delete";
	const result = await gateway.getCurrentEpoch(identity, operation);
	return result.ok
		? { ok: true, epoch: result.current_epoch }
		: { ok: false, failure: result.failure };
}

/** Keep lazy read admission with its MCP result until response ownership settles it. */
export async function settleMcpRead<T extends object, Row, Metadata>(
	session: LazyReadSession<Row, Metadata>,
	read: () => Promise<McpReadOutcome<T>>,
): Promise<McpReadOutcome<T>> {
	let completion: AdmissionCompletion = "settled";
	let outcome: McpReadOutcome<T>;
	try {
		outcome = await read();
	} catch (error) {
		completion =
			error instanceof ReadBatchFailure || error instanceof ReadAborted
				? "settled"
				: "uncertain";
		outcome = {
			ok: false,
			failure:
				error instanceof ReadAborted
					? { kind: "invalid_request" }
					: error instanceof ReadBatchFailure
						? error.failure
						: unexpectedFailure(error),
		};
	}
	return {
		...outcome,
		owner: createMcpReadOwner(
			completion,
			() => session.cancel(),
			(completion) => session.finish(completion),
		),
	};
}

/** Keep completed preparation settlement with the MCP response owner. */
function completedMcpReadOwner(
	settle: ReadAdmissionSettlement,
	completion: AdmissionCompletion,
): McpReadOwner {
	return createMcpReadOwner(completion, async () => {}, settle, true);
}

/** Transfer an admitted preparation failure to the MCP response lifecycle. */
export function ownMcpReadPreparationFailure<T extends object>(
	opened: Extract<ReadOutcome<unknown>, { ok: false }>,
): McpReadOutcome<T> {
	return opened.settle
		? {
				ok: false,
				failure: opened.failure,
				owner: completedMcpReadOwner(
					opened.settle,
					opened.completion ?? "settled",
				),
			}
		: { ok: false, failure: opened.failure };
}

/**
 * Attach the response owner of one completed single-ticket read to its outcome.
 * The read work has ended, so cancellation has nothing to join. `finish` settles the durable
 * admission once, as uncertain when either the read or the response was uncertain.
 */
export function ownedMcpReadOutcome<T extends object>(
	outcome: McpReadOutcome<T>,
	completion: AdmissionCompletion,
	finish: (completion: AdmissionCompletion) => Promise<AdmissionFinishResult>,
): McpReadOutcome<T> {
	return {
		...outcome,
		owner: createMcpReadOwner(completion, async () => {}, finish),
	};
}

/** Combine application certainty with response producer completion before durable finish. */
function createMcpReadOwner(
	completion: AdmissionCompletion,
	cancel: () => Promise<void>,
	finish: (completion: AdmissionCompletion) => Promise<AdmissionFinishResult>,
	sourceComplete = false,
): McpReadOwner {
	let finished: Promise<AdmissionFinishResult> | undefined;
	return {
		completion,
		sourceComplete,
		cancel,
		/** Keep one settlement promise across repeated response callbacks. */
		finish(responseCompletion) {
			const effectiveCompletion =
				completion === "uncertain" || responseCompletion === "uncertain"
					? "uncertain"
					: "settled";
			finished ??= finish(effectiveCompletion);
			return finished;
		},
	};
}

/**
 * Traverse bounded manifest batches and keep the selected rows within the MCP list budget.
 * `select` chooses rows; only chosen rows count against the budget. `toEntry` builds one
 * result row; undefined means the row lacks required metadata and fails the list with
 * `internal_error`. More than the budget, or a manifest that still has a next page, returns
 * `result_too_large` without a partial list. Read ownership transfers with the outcome.
 */
export async function listMcpManifestEntries<Entry extends object>(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	signal: AbortSignal | undefined,
	select: (row: MetadataManifestRow) => boolean,
	toEntry: (row: MetadataManifestRow) => Entry | undefined,
): Promise<McpReadOutcome<{ entries: Entry[] }>> {
	const opened = await openManifestRead(
		gateway,
		identity,
		undefined,
		signal,
		MCP_MANIFEST_SCAN_LIMIT,
	);
	if (!opened.ok)
		return ownMcpReadPreparationFailure<{ entries: Entry[] }>(opened);
	return settleMcpRead(opened.body, async () => {
		const entries: Entry[] = [];
		const budget = new McpListResultBudget();
		for (;;) {
			const batch = await opened.body.readBatch();
			for (const row of batch.rows) {
				if (!select(row)) continue;
				const entry = toEntry(row);
				if (entry === undefined)
					return { ok: false, failure: { kind: "internal_error" } };
				if (!budget.add(entry))
					return { ok: false, failure: { kind: "result_too_large" } };
				entries.push(entry);
			}
			if (batch.next_page !== null)
				return { ok: false, failure: { kind: "result_too_large" } };
			if (batch.done)
				return { ok: true, epoch: opened.body.body.epoch, value: { entries } };
		}
	});
}

/**
 * List live Markdown and Canvas notes within the shared MCP list budget.
 *
 * Include eligible HTTPS links when the option is omitted or true. False omits
 * the URL field. Paths without a trusted origin or with ambiguous `#` stay unlinked.
 * An optional full-path `glob` combines with `prefix` by AND. The result budget counts only
 * matching rows.
 */
export async function listMcpNotes(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	prefix?: string,
	includeLarge = false,
	signal?: AbortSignal,
	includeUrl = true,
	publicWorkerOrigin?: string,
	glob?: string,
): Promise<McpReadOutcome<Pick<McpListNotesResult, "entries">>> {
	const matcher = glob === undefined ? undefined : compilePathGlob(glob);
	return listMcpManifestEntries(
		gateway,
		identity,
		signal,
		(row) =>
			!row.deleted &&
			(classifyFilePath(row.path) === "markdown" ||
				classifyFilePath(row.path) === "canvas") &&
			(includeLarge || !row.large) &&
			(prefix === undefined || row.path.startsWith(prefix)) &&
			(matcher === undefined || matcher.matches(row.path)),
		(row): McpListNotesResult["entries"][number] | undefined =>
			row.updated_at === undefined
				? undefined
				: {
						path: row.path,
						etag: row.etag,
						size: row.size,
						updated_at: row.updated_at,
						large: row.large,
						...noteBridgeUrl(row.path, publicWorkerOrigin, includeUrl),
					},
	);
}

/**
 * Read one selected revision and transfer its admission with the bounded fragment.
 *
 * Include an HTTPS URL when requested and the configured origin is trusted.
 * Stale ETag tombstone receipts stay successful and omit the URL.
 * With `exclude_frontmatter`, a current read returns only body text of the window and adds
 * `body_offset`; a frontmatter past the first 65,536 UTF-16 units fails with
 * `frontmatter_too_large`. A stale ETag result is unchanged, so its `truncated` keeps the plain
 * rule of the requested window, and it has no `body_offset`.
 *
 * Every read asks the Vault for the guide chain of the path and returns it as `guide`. Only a
 * token tool (`read_note` and `read_notes` items, `tokenTool` true) asks for a `guide_token`,
 * and only for a whole-note selection (see `requestsGuideToken`).
 */
export async function readMcpNote(
	gateway: Pick<
		TextVaultGateway,
		"authorize" | "readText" | "readBlobMetadata" | "finishAdmission"
	>,
	identity: AuthorizationContext,
	input: McpReadNoteInput,
	store: BlobContentStore,
	signal?: AbortSignal,
	publicWorkerOrigin?: string,
	tokenTool = false,
): Promise<McpReadOutcome<Omit<McpReadNoteResult, "epoch">>> {
	const includeUrl = input.include_url !== false;
	const guide = {
		token: tokenTool && requestsGuideToken(input),
		...(input.etag === undefined ? {} : { etag: input.etag }),
	};
	const begun = await gateway.authorize(identity, {
		op: "read",
		paths: [input.path],
		precondition: { kind: "none" },
		payload_hash: EMPTY_PAYLOAD_HASH,
		size: 0,
	});
	if (!begun.ok) return { ok: false, failure: begun.failure };
	let completion: AdmissionCompletion = "settled";
	let outcome: McpReadOutcome<Omit<McpReadNoteResult, "epoch">>;
	try {
		outcome = await (async () => {
			if (signal?.aborted)
				return { ok: false, failure: { kind: "invalid_request" } };
			completion = "uncertain";
			const excludeFrontmatter = input.exclude_frontmatter === true;
			const selected = await gateway.readText(
				identity,
				{
					path: input.path,
					offset: input.offset,
					length: input.length,
					...(excludeFrontmatter ? { exclude_frontmatter: true } : {}),
				},
				begun.ticket.id,
				guide,
			);
			completion = "settled";
			if (signal?.aborted)
				throw new DOMException("Request aborted", "AbortError");
			if (!selected.ok) {
				if (selected.failure.kind !== "not_implemented")
					return { ok: false, failure: selected.failure };
				completion = "uncertain";
				const blob = await gateway.readBlobMetadata(
					identity,
					{ path: input.path },
					begun.ticket.id,
					guide,
				);
				completion = "settled";
				if (signal?.aborted)
					throw new DOMException("Request aborted", "AbortError");
				if (!blob.ok) return { ok: false, failure: blob.failure };
				const epoch = blob.body.etag.slice(1, 33);
				if (input.etag !== undefined && input.etag !== blob.body.etag)
					return {
						ok: true,
						epoch,
						value: {
							path: input.path,
							etag: blob.body.etag,
							truncated: true,
							...noteBridgeUrl(
								input.path,
								publicWorkerOrigin,
								includeUrl && !blob.body.deleted,
							),
							...(blob.guide === undefined ? {} : { guide: blob.guide }),
						},
					};
				if (blob.body.deleted)
					return { ok: false, failure: { kind: "not_found" } };
				try {
					const { body_offset, ...content } = await readBlobTextFragment(
						store,
						blob.body.hash,
						blob.body.size,
						input.offset ?? 0,
						input.length ?? 1_000_000,
						signal,
						excludeFrontmatter,
					);
					if (body_offset === null)
						return { ok: false, failure: { kind: "frontmatter_too_large" } };
					return {
						ok: true,
						epoch,
						value: {
							path: input.path,
							etag: blob.body.etag,
							...content,
							...noteBridgeUrl(input.path, publicWorkerOrigin, includeUrl),
							...(excludeFrontmatter ? { body_offset } : {}),
							...(blob.guide === undefined ? {} : { guide: blob.guide }),
						},
					};
				} catch (error) {
					if (signal?.aborted)
						return { ok: false, failure: { kind: "invalid_request" } };
					return {
						ok: false,
						failure:
							error instanceof RangeError
								? { kind: "result_too_large" }
								: { kind: "internal_error" },
					};
				}
			}
			const epoch = selected.body.etag.slice(1, 33);
			if (input.etag !== undefined && input.etag !== selected.body.etag)
				return {
					ok: true,
					epoch,
					value: {
						path: input.path,
						etag: selected.body.etag,
						truncated: selected.body.truncated,
						...noteBridgeUrl(
							input.path,
							publicWorkerOrigin,
							includeUrl && !selected.body.deleted,
						),
						...(selected.guide === undefined ? {} : { guide: selected.guide }),
					},
				};
			if (selected.body.deleted)
				return { ok: false, failure: { kind: "not_found" } };
			const bodyOffset = selected.body.body_offset;
			if (excludeFrontmatter && bodyOffset === null)
				return { ok: false, failure: { kind: "frontmatter_too_large" } };
			if (
				excludeFrontmatter &&
				(bodyOffset === undefined || selected.body.body_truncated === undefined)
			)
				return { ok: false, failure: { kind: "internal_error" } };
			return {
				ok: true,
				epoch,
				value: {
					path: input.path,
					etag: selected.body.etag,
					content: selected.body.content ?? "",
					truncated: excludeFrontmatter
						? selected.body.body_truncated === true
						: selected.body.truncated,
					...noteBridgeUrl(input.path, publicWorkerOrigin, includeUrl),
					...(excludeFrontmatter && typeof bodyOffset === "number"
						? { body_offset: bodyOffset }
						: {}),
					...(selected.guide === undefined ? {} : { guide: selected.guide }),
					...(selected.guide_token === undefined
						? {}
						: { guide_token: selected.guide_token }),
				},
			};
		})();
	} catch (error) {
		outcome = {
			ok: false,
			failure: signal?.aborted
				? { kind: "invalid_request" }
				: unexpectedFailure(error),
		};
	}
	return ownedMcpReadOutcome(outcome, completion, (effectiveCompletion) =>
		gateway.finishAdmission(identity, begun.ticket.id, effectiveCompletion),
	);
}

/**
 * Read one heading section of the current note revision under the `read_note` admission.
 * The note read and its response ownership are the `read_note` ones. `result_too_large` has
 * two sources. The `read_note` path returns it for a blob-stored note whose first 1,000,000
 * UTF-16 units encode to more than 1,000,000 UTF-8 bytes. This function returns it for a
 * truncated read (more than 1,000,000 UTF-16 units) or a read without text, because a partial
 * text cannot prove where a section ends. Heading failures are `heading_not_found` and
 * `heading_not_unique`.
 */
export async function readSectionMcpNote(
	gateway: Parameters<typeof readMcpNote>[0],
	identity: AuthorizationContext,
	input: McpReadSectionInput,
	store: BlobContentStore,
	signal?: AbortSignal,
	publicWorkerOrigin?: string,
): Promise<McpReadOutcome<Omit<McpReadSectionResult, "epoch">>> {
	const read = await readMcpNote(
		gateway,
		identity,
		{ path: input.path, include_url: input.include_url },
		store,
		signal,
		publicWorkerOrigin,
	);
	if (!read.ok) return read;
	const { owner } = read;
	if (read.value.truncated || read.value.content === undefined)
		return { ok: false, failure: { kind: "result_too_large" }, owner };
	const content = read.value.content;
	const section = findMarkdownSection(
		content,
		input.heading,
		input.include_subheadings !== false,
	);
	if (!section.ok) return { ok: false, failure: section.failure, owner };
	return {
		ok: true,
		epoch: read.epoch,
		owner,
		value: {
			path: read.value.path,
			etag: read.value.etag,
			heading: section.heading,
			content: content.slice(section.offset, section.offset + section.length),
			range: { offset: section.offset, length: section.length },
			...(read.value.url === undefined ? {} : { url: read.value.url }),
			...(read.value.guide === undefined ? {} : { guide: read.value.guide }),
		},
	};
}

/**
 * Stream immutable UTF-8 bytes and retain only one bounded UTF-16 fragment.
 * Join the first native cancellation before response ownership can transfer.
 *
 * With `excludeFrontmatter`, the reader buffers decoded text only until it holds the first
 * 65,538 UTF-16 units (or the stream ends), finds the body start there, and then selects
 * `[max(offset, body_offset), offset + length)` as the stream continues. `body_offset` is null,
 * with empty content and no further reads, when the frontmatter does not end in the prefix.
 * Without it, `body_offset` is 0 and the fragment and `truncated` keep the plain window rule.
 * Throws `RangeError` when the fragment encodes to more than 1,000,000 UTF-8 bytes.
 */
async function readBlobTextFragment(
	store: BlobContentStore,
	hash: string,
	size: number,
	offset: number,
	length: number,
	signal?: AbortSignal,
	excludeFrontmatter = false,
): Promise<{
	content: string;
	truncated: boolean;
	body_offset: number | null;
}> {
	const stream = await store.read(hash, size);
	const reader = stream.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const encoder = new TextEncoder();
	const end = offset + length;
	const prefixUnits = FRONTMATTER_PREFIX_UNITS + FRONTMATTER_LOOKAHEAD_UNITS;
	let total = 0;
	let selected = "";
	let start = offset;
	let bodyOffset = (excludeFrontmatter ? undefined : 0) as
		| number
		| null
		| undefined;
	let pending = "";
	let cancellation: Promise<void> | undefined;
	/** Retain the first native cancellation promise until blob cleanup settles. */
	const abortRead = () => {
		cancellation ??= reader.cancel(signal?.reason);
		void cancellation.catch(() => undefined);
	};
	/** Keep the part of one decoded text inside `[start, end)` and advance the unit count. */
	const take = (text: string) => {
		const from = Math.max(start - total, 0);
		const to = Math.min(end - total, text.length);
		if (to > from) selected += text.slice(from, to);
		total += text.length;
	};
	/**
	 * Find the body start in the buffered prefix, release the buffer to selection, and return the
	 * body start, or null for a frontmatter that does not end in the prefix.
	 */
	const resolveBoundary = (complete: boolean): number | null => {
		const found = frontmatterBodyOffset(
			pending.slice(0, prefixUnits),
			complete,
		);
		bodyOffset = found;
		if (found === null) return null;
		start = Math.max(offset, found);
		const buffered = pending;
		pending = "";
		take(buffered);
		return found;
	};
	/** Buffer decoded text until the boundary is known, then select it directly. */
	const feed = (text: string) => {
		if (bodyOffset !== undefined) return take(text);
		pending += text;
		if (pending.length >= prefixUnits) resolveBoundary(false);
	};
	if (signal?.aborted) abortRead();
	else signal?.addEventListener("abort", abortRead, { once: true });
	try {
		for (;;) {
			if (signal?.aborted)
				throw new DOMException("Request aborted", "AbortError");
			const item = await reader.read();
			if (signal?.aborted)
				throw new DOMException("Request aborted", "AbortError");
			if (item.done) break;
			feed(decoder.decode(item.value, { stream: true }));
			if (bodyOffset === null)
				return { content: "", truncated: true, body_offset: null };
		}
		feed(decoder.decode());
		if (bodyOffset === undefined) bodyOffset = resolveBoundary(true);
		if (bodyOffset === null)
			return { content: "", truncated: true, body_offset: null };
		if (encoder.encode(selected).byteLength > 1_000_000)
			throw new RangeError("MCP note fragment exceeds its output limit");
		const truncated = excludeFrontmatter
			? bodyReadWindow(total, bodyOffset, offset, length).truncated
			: offset > 0 || end < total;
		return { content: selected, truncated, body_offset: bodyOffset };
	} finally {
		signal?.removeEventListener("abort", abortRead);
		abortRead();
		await cancellation?.catch(() => undefined);
		reader.releaseLock();
	}
}

/** Optional MCP search filters. Absent members keep the unfiltered search. */
export type McpSearchFilters = Readonly<{
	/** One path prefix or a list of prefixes. A note matches when any prefix matches. */
	prefix?: string | readonly string[];
	/** Require the match to stand alone between non-word characters. */
	whole_word?: boolean;
	/** Note part that must hold the match. */
	scope?: SearchRequest["scope"];
	/** Add the nearest preceding heading to each hit. */
	include_heading?: boolean;
}>;

/**
 * Search under existing read admission and transfer it to response production.
 *
 * `query` is one string or a list of 1 to 5; a list adds `matched_query` to each hit.
 * Include eligible hit URLs when the option is omitted or true. False omits them.
 * Paths without a trusted origin or with ambiguous `#` stay unlinked. Filters pass to the
 * Durable Object only when present, so a call without filters runs the unfiltered query.
 */
export async function searchMcpNotes(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	query: string | readonly string[],
	limit?: number,
	signal?: AbortSignal,
	includeUrl = true,
	publicWorkerOrigin?: string,
	filters: McpSearchFilters = {},
): Promise<McpReadOutcome<Omit<McpSearchNotesResult, "epoch">>> {
	const prefix =
		typeof filters.prefix === "string" ? [filters.prefix] : filters.prefix;
	const result = await readSearch(
		gateway,
		identity,
		{
			query: typeof query === "string" ? query : [...query],
			limit: limit ?? 20,
			...(prefix === undefined ? {} : { prefix: [...prefix] }),
			...(filters.whole_word === undefined
				? {}
				: { whole_word: filters.whole_word }),
			...(filters.scope === undefined ? {} : { scope: filters.scope }),
			...(filters.include_heading === undefined
				? {}
				: { include_heading: filters.include_heading }),
		},
		signal,
	);
	if (!result.ok)
		return result.settle
			? {
					ok: false,
					failure: result.failure,
					owner: completedMcpReadOwner(
						result.settle,
						result.completion ?? "settled",
					),
				}
			: { ok: false, failure: result.failure };
	const epoch = result.body.epoch;
	const { epoch: _epoch, ...value } = result.body;
	return {
		ok: true,
		epoch,
		value: includeUrl
			? {
					...value,
					results: value.results.map((hit) => ({
						...hit,
						...noteBridgeUrl(hit.path, publicWorkerOrigin, true),
					})),
				}
			: value,
		owner: createMcpReadOwner(
			"settled",
			async () => {},
			(completion) => result.finish(completion),
		),
	};
}

/** Read bounded retained history and transfer its admission to response production. */
export async function historyMcpNote(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	path: string,
	signal?: AbortSignal,
): Promise<McpReadOutcome<Pick<McpHistoryResult, "entries">>> {
	const opened = await openHistoryRead(
		gateway,
		identity,
		path,
		undefined,
		signal,
	);
	if (!opened.ok)
		return ownMcpReadPreparationFailure<Pick<McpHistoryResult, "entries">>(
			opened,
		);
	return settleMcpRead(opened.body, async () => {
		const entries: McpHistoryResult["entries"][number][] = [];
		for (;;) {
			const batch = await opened.body.readBatch();
			if (entries.length + batch.rows.length > 256)
				return { ok: false, failure: { kind: "result_too_large" } };
			entries.push(...batch.rows);
			if (batch.next_page !== null)
				return { ok: false, failure: { kind: "result_too_large" } };
			if (batch.done)
				return { ok: true, epoch: opened.body.body.epoch, value: { entries } };
		}
	});
}

/**
 * Run one structured query page under one body-free read admission and transfer it to response
 * production. Include eligible row URLs when `include_url` is omitted or true. A row URL is the
 * canonical bridge URL. A frontmatter `url` property stays inside `properties`.
 */
export async function queryMcpNotes(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	input: McpQueryNotesInput,
	signal?: AbortSignal,
	publicWorkerOrigin?: string,
): Promise<McpReadOutcome<Omit<McpQueryNotesResult, "epoch">>> {
	const { include_url: includeUrl, ...request } = input;
	const result = await readNoteQuery(gateway, identity, request, signal);
	if (!result.ok)
		return result.settle
			? {
					ok: false,
					failure: result.failure,
					owner: completedMcpReadOwner(
						result.settle,
						result.completion ?? "settled",
					),
				}
			: { ok: false, failure: result.failure };
	const { epoch, ...value } = result.body;
	return {
		ok: true,
		epoch,
		value: {
			...value,
			rows: value.rows.map((row) => ({
				...row,
				...noteBridgeUrl(row.path, publicWorkerOrigin, includeUrl !== false),
			})),
		},
		owner: createMcpReadOwner(
			"settled",
			async () => {},
			(completion) => result.finish(completion),
		),
	};
}

/** `read_notes` outcome plus content-free counts for the log line. */
export type McpReadNotesOutcome = McpReadOutcome<
	Omit<McpReadNotesResult, "epoch">
> & {
	/** Distinct `read_note` reads that started, including reads discarded by the budget. */
	reads?: number;
	/**
	 * UTF-8 bytes of the serialized `{epoch, items}` structured result, summed from the item sizes
	 * that the budget already counted, so the log needs no second encoded copy.
	 */
	outputBytes?: number;
};

/** Failures of one item that end the whole batch, as they end `read_note`. */
const BATCH_FATAL_FAILURES = new Set(["forbidden_scope", "revoked"]);

/** Encode one item failure with its canonical public code and, when known, its ETag. */
function batchItemFailure(
	index: number,
	path: string,
	failure: Extract<McpReadOutcome<object>, { ok: false }>["failure"],
): McpReadNotesItemResult {
	if (
		failure.kind === "result_too_large" ||
		failure.kind === "frontmatter_too_large" ||
		failure.kind === "internal_error"
	)
		return { index, path, ok: false, code: failure.kind };
	const body = encodeFileFailure(failure).body;
	return {
		index,
		path,
		ok: false,
		code: body.error,
		...(body.etag === undefined ? {} : { etag: body.etag }),
	};
}

/**
 * UTF-8 bytes of one item result as `JSON.stringify` writes it. The content string is counted with
 * {@link jsonStringBytes}, so a large content gets no second serialized copy.
 */
function batchItemBytes(item: McpReadNotesItemResult): number {
	if (!("content" in item) || item.content === undefined)
		return utf8Length(JSON.stringify(item));
	return (
		utf8Length(JSON.stringify({ ...item, content: "" })) -
		2 +
		jsonStringBytes(item.content)
	);
}

/** One finished distinct read, or a thrown authorization that the batch reports as an item. */
type BatchRead = McpReadOutcome<Omit<McpReadNoteResult, "epoch">>;

/**
 * Read up to 25 notes with the `read_note` contract and return them in input order.
 *
 * Each distinct item (same path, ETag, offset, length, and `exclude_frontmatter`, where absent and
 * false are the same value) runs once through `readMcpNote`, so it
 * gets the `read_note` admission, epoch, ETag, tombstone, blob, and fragment rules. An equal later
 * item returns `duplicate_of`. A read starts only inside a window of four distinct items after the
 * first item that is not yet accounted, so at most four reads run and at most four finished
 * results wait in memory. Each read settles its admission as soon as its result is in memory.
 *
 * The batch stops starting reads after an uncertain read (its admission row stays until its
 * deadline), an overloaded read, or an `admission_limited` refusal. Every item that did not start
 * then returns `batch_stopped`. So the rows of running reads plus retained uncertain rows stay at
 * most four. A scope or revocation failure of any item or of a settlement fails the whole call.
 * An abort starts no more reads and fails the call with `invalid_request`. The request keeps its
 * MCP read slot until response EOF, because the returned owner is not source-complete.
 *
 * Serialized item bytes count against `NOTE_QUERY_LIMITS.batchResultBytes` in input order. The
 * first item past the budget and every later item return `batch_budget_exceeded`, and a later
 * item that has not started does not read.
 */
export async function readNotesMcp(
	gateway: Parameters<typeof readMcpNote>[0] &
		Pick<TextVaultGateway, "getCurrentEpoch">,
	identity: AuthorizationContext,
	input: McpReadNotesInput,
	store: BlobContentStore,
	signal?: AbortSignal,
	publicWorkerOrigin?: string,
): Promise<McpReadNotesOutcome> {
	const items = input.items;
	const firstOf = new Map<string, number>();
	const duplicateOf = items.map((item, index) => {
		const key = JSON.stringify([
			item.path,
			item.etag ?? null,
			item.offset ?? null,
			item.length ?? null,
			item.exclude_frontmatter === true,
		]);
		const first = firstOf.get(key);
		if (first === undefined) firstOf.set(key, index);
		return first;
	});
	const distinct = items.flatMap((_, index) =>
		duplicateOf[index] === undefined ? [index] : [],
	);
	const window = NOTE_QUERY_LIMITS.batchConcurrency;
	const finished = new Map<number, BatchRead>();
	const results: (McpReadNotesItemResult | undefined)[] = items.map(
		() => undefined,
	);
	const sizes = items.map(() => 0);
	let next = 0;
	let committed = 0;
	let budgetUsed = 0;
	let exhaustedFrom = Number.POSITIVE_INFINITY;
	let stopped = false;
	let aborted = false;
	let fatal: FileFailure | undefined;
	let thrown: { error: unknown } | undefined;
	let epoch: string | undefined;
	let reads = 0;
	/** Store one final item result and its serialized size. */
	const settleItem = (index: number, result: McpReadNotesItemResult) => {
		results[index] = result;
		sizes[index] = batchItemBytes(result);
	};
	/** Account finished reads in input order and give unstarted items their final code. */
	const commit = () => {
		for (; committed < distinct.length; committed += 1) {
			const index = distinct[committed] ?? 0;
			const path = items[index]?.path ?? "";
			if (committed >= next) {
				if (index >= exhaustedFrom)
					settleItem(index, {
						index,
						path,
						ok: false,
						code: "batch_budget_exceeded",
					});
				else if (stopped)
					settleItem(index, { index, path, ok: false, code: "batch_stopped" });
				else return;
				continue;
			}
			const outcome = finished.get(committed);
			if (outcome === undefined) return;
			finished.delete(committed);
			if (index >= exhaustedFrom) {
				settleItem(index, {
					index,
					path,
					ok: false,
					code: "batch_budget_exceeded",
				});
				continue;
			}
			if (!outcome.ok) {
				settleItem(index, batchItemFailure(index, path, outcome.failure));
				continue;
			}
			const { path: _path, ...value } = outcome.value;
			const result: McpReadNotesItemResult = {
				index,
				path,
				ok: true,
				...value,
			};
			const bytes = batchItemBytes(result);
			if (budgetUsed + bytes > NOTE_QUERY_LIMITS.batchResultBytes) {
				exhaustedFrom = index;
				settleItem(index, {
					index,
					path,
					ok: false,
					code: "batch_budget_exceeded",
				});
				continue;
			}
			budgetUsed += bytes;
			epoch ??= outcome.epoch;
			results[index] = result;
			sizes[index] = bytes;
		}
	};
	/** Run one distinct read, settle its admission, and record how it ends the batch. */
	const run = async (position: number) => {
		const index = distinct[position] ?? 0;
		const item = items[index];
		if (item === undefined) return;
		reads += 1;
		let outcome: BatchRead;
		try {
			outcome = await readMcpNote(
				gateway,
				identity,
				{ ...item, include_url: input.include_url },
				store,
				signal,
				publicWorkerOrigin,
				true,
			);
		} catch (error) {
			stopped = true;
			if (error instanceof VaultOverloaded) {
				finished.set(position, { ok: false, failure: error.failure });
				commit();
			} else thrown ??= { error };
			return;
		}
		const owner = outcome.owner;
		if (owner?.completion === "uncertain") stopped = true;
		if (owner !== undefined) {
			let settlement: AdmissionFinishResult | undefined;
			try {
				await settleReadAdmission(async () => {
					settlement = await owner.finish("settled");
					return settlement;
				});
			} catch (error) {
				stopped = true;
				if (
					settlement?.ok === false &&
					BATCH_FATAL_FAILURES.has(settlement.failure.kind)
				)
					fatal ??= settlement.failure as FileFailure;
				else thrown ??= { error };
				return;
			}
		}
		if (!outcome.ok && BATCH_FATAL_FAILURES.has(outcome.failure.kind)) {
			fatal ??= outcome.failure as FileFailure;
			return;
		}
		if (!outcome.ok && outcome.failure.kind === "admission_limited")
			stopped = true;
		if (signal?.aborted) aborted = true;
		finished.set(position, outcome);
		commit();
	};
	const running = new Set<Promise<void>>();
	for (;;) {
		if (signal?.aborted) aborted = true;
		while (
			!stopped &&
			!aborted &&
			fatal === undefined &&
			thrown === undefined &&
			next < distinct.length &&
			next < committed + window &&
			(distinct[next] ?? 0) < exhaustedFrom
		) {
			const task: Promise<void> = run(next).finally(() => running.delete(task));
			next += 1;
			running.add(task);
		}
		if (running.size === 0) break;
		await Promise.race(running);
	}
	if (fatal !== undefined) return { ok: false, failure: fatal, reads };
	if (aborted)
		return { ok: false, failure: { kind: "invalid_request" }, reads };
	if (thrown !== undefined) throw thrown.error;
	commit();
	if (epoch === undefined) {
		const current = await currentMcpEpoch(gateway, identity);
		if (!current.ok) return { ok: false, failure: current.failure, reads };
		epoch = current.epoch;
	}
	const output = items.map((item, index): McpReadNotesItemResult => {
		const first = duplicateOf[index];
		if (first !== undefined) {
			const duplicate = { index, path: item.path, duplicate_of: first };
			sizes[index] = batchItemBytes(duplicate);
			return duplicate;
		}
		const result = results[index];
		if (result !== undefined) return result;
		const missing = {
			index,
			path: item.path,
			ok: false as const,
			code: "internal_error",
		};
		sizes[index] = batchItemBytes(missing);
		return missing;
	});
	const outputBytes =
		utf8Length(`{"epoch":${JSON.stringify(epoch)},"items":[]}`) +
		Math.max(0, output.length - 1) +
		sizes.reduce((total, size) => total + size, 0);
	return {
		ok: true,
		epoch,
		value: { items: output },
		owner: createMcpReadOwner(
			"settled",
			async () => {},
			async () => ({ ok: true }),
		),
		reads,
		outputBytes,
	};
}
