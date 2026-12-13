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
import type { BlobContentStore } from "@worker/application/blobs";
import type { HistoryVaultGateway } from "@worker/application/history";
import { findMarkdownSection } from "@worker/application/markdown-sections";
import { McpListResultBudget } from "@worker/application/mcp-list-budget";
import {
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
import { unexpectedFailure } from "@worker/application/vault-overload";

/** Bound manifest traversal to a safe integer while retaining only bounded batches. */
const MCP_MANIFEST_SCAN_LIMIT = Number.MAX_SAFE_INTEGER;

/** Gateways required to map MCP reads to the existing durable read operations. */
export type McpNotesGateway = TextVaultGateway &
	HistoryVaultGateway &
	ReadVaultGateway &
	SearchVaultGateway &
	NoteQueryVaultGateway;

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

/** One bounded MCP read result or canonical application failure with optional authority. */
export type McpReadOutcome<T extends object> =
	| { ok: true; epoch: string; value: T; owner?: McpReadOwner }
	| {
			ok: false;
			failure:
				| FileFailure
				| { kind: "result_too_large" }
				| { kind: "internal_error" };
			owner?: McpReadOwner;
	  };

/** Current epoch or the authoritative scope and revocation failure. */
export type McpEpochOutcome =
	| { ok: true; epoch: string }
	| { ok: false; failure: FileFailure };

/** Build a path-only bridge URL from the configured canonical Worker origin. */
function noteBridgeUrl(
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
 * Traverse bounded manifest batches and bound matching MCP result rows and bytes.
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
	const opened = await openManifestRead(
		gateway,
		identity,
		undefined,
		signal,
		MCP_MANIFEST_SCAN_LIMIT,
	);
	if (!opened.ok)
		return ownMcpReadPreparationFailure<Pick<McpListNotesResult, "entries">>(
			opened,
		);
	return settleMcpRead(opened.body, async () => {
		const entries: McpListNotesResult["entries"][number][] = [];
		const budget = new McpListResultBudget();
		for (;;) {
			const batch = await opened.body.readBatch();
			for (const row of batch.rows) {
				if (
					row.deleted ||
					(classifyFilePath(row.path) !== "markdown" &&
						classifyFilePath(row.path) !== "canvas") ||
					(!includeLarge && row.large) ||
					(prefix !== undefined && !row.path.startsWith(prefix)) ||
					(matcher !== undefined && !matcher.matches(row.path))
				)
					continue;
				if (row.updated_at === undefined)
					return { ok: false, failure: { kind: "internal_error" } };
				const bridgeUrl = noteBridgeUrl(
					row.path,
					publicWorkerOrigin,
					includeUrl,
				);
				const entry = {
					path: row.path,
					etag: row.etag,
					size: row.size,
					updated_at: row.updated_at,
					large: row.large,
					...bridgeUrl,
				};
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
 * Read one selected revision and transfer its admission with the bounded fragment.
 *
 * Include an HTTPS URL when requested and the configured origin is trusted.
 * Stale ETag tombstone receipts stay successful and omit the URL.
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
): Promise<McpReadOutcome<Omit<McpReadNoteResult, "epoch">>> {
	const includeUrl = input.include_url !== false;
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
			const selected = await gateway.readText(
				identity,
				{ path: input.path, offset: input.offset, length: input.length },
				begun.ticket.id,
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
						},
					};
				if (blob.body.deleted)
					return { ok: false, failure: { kind: "not_found" } };
				try {
					const content = await readBlobTextFragment(
						store,
						blob.body.hash,
						blob.body.size,
						input.offset ?? 0,
						input.length ?? 1_000_000,
						signal,
					);
					return {
						ok: true,
						epoch,
						value: {
							path: input.path,
							etag: blob.body.etag,
							...content,
							...noteBridgeUrl(input.path, publicWorkerOrigin, includeUrl),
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
					},
				};
			if (selected.body.deleted)
				return { ok: false, failure: { kind: "not_found" } };
			return {
				ok: true,
				epoch,
				value: {
					path: input.path,
					etag: selected.body.etag,
					content: selected.body.content ?? "",
					truncated: selected.body.truncated,
					...noteBridgeUrl(input.path, publicWorkerOrigin, includeUrl),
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
	const owner = createMcpReadOwner(
		completion,
		async () => {},
		(effectiveCompletion) =>
			gateway.finishAdmission(identity, begun.ticket.id, effectiveCompletion),
	);
	return { ...outcome, owner };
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
		},
	};
}

/**
 * Stream immutable UTF-8 bytes and retain only one bounded UTF-16 fragment.
 * Join the first native cancellation before response ownership can transfer.
 */
async function readBlobTextFragment(
	store: BlobContentStore,
	hash: string,
	size: number,
	offset: number,
	length: number,
	signal?: AbortSignal,
): Promise<{ content: string; truncated: boolean }> {
	const stream = await store.read(hash, size);
	const reader = stream.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const encoder = new TextEncoder();
	const end = offset + length;
	let total = 0;
	let selected = "";
	let cancellation: Promise<void> | undefined;
	/** Retain the first native cancellation promise until blob cleanup settles. */
	const abortRead = () => {
		cancellation ??= reader.cancel(signal?.reason);
		void cancellation.catch(() => undefined);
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
			const text = decoder.decode(item.value, { stream: true });
			const start = Math.max(offset - total, 0);
			const stop = Math.min(end - total, text.length);
			if (stop > start) selected += text.slice(start, stop);
			total += text.length;
		}
		const tail = decoder.decode();
		const start = Math.max(offset - total, 0);
		const stop = Math.min(end - total, tail.length);
		if (stop > start) selected += tail.slice(start, stop);
		total += tail.length;
		if (encoder.encode(selected).byteLength > 1_000_000)
			throw new RangeError("MCP note fragment exceeds its output limit");
		return { content: selected, truncated: offset > 0 || end < total };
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
 * Include eligible hit URLs when the option is omitted or true. False omits them.
 * Paths without a trusted origin or with ambiguous `#` stay unlinked. Filters pass to the
 * Durable Object only when present, so a call without filters runs the unfiltered query.
 */
export async function searchMcpNotes(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	query: string,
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
			query,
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

/** `read_notes` outcome plus the count of item reads that ran, for the content-free log line. */
export type McpReadNotesOutcome = McpReadOutcome<
	Omit<McpReadNotesResult, "epoch">
> & {
	/** Distinct `read_note` reads that ran, including reads discarded by the budget. */
	reads?: number;
};

/** Failures of one item that end the whole batch, as they end `read_note`. */
const BATCH_FATAL_FAILURES = new Set(["forbidden_scope", "revoked"]);

/** Encode one item failure with its canonical public code and, when known, its ETag. */
function batchItemFailure(
	index: number,
	path: string,
	failure: Extract<McpReadOutcome<object>, { ok: false }>["failure"],
): McpReadNotesItemResult {
	if (failure.kind === "result_too_large" || failure.kind === "internal_error")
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
 * Read up to 25 notes with the `read_note` contract and return them in input order.
 *
 * Each distinct item (same path, ETag, offset, and length) runs once through `readMcpNote`, so it
 * gets the `read_note` admission, epoch, ETag, tombstone, blob, and fragment rules. An equal
 * later item returns `duplicate_of`. At most four reads run at a time. Each read settles its
 * admission as soon as its result is in memory, so one batch never holds more than four durable
 * admission rows. The request keeps its MCP read slot until response EOF, because the returned
 * owner is not source-complete.
 *
 * Content counts against a 4,000,000-byte budget in input order. The first item past the budget
 * and every later item return `batch_budget_exceeded`. A later item that has not started its read
 * does not read. A scope or revocation failure of any item fails the whole call.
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
		]);
		const first = firstOf.get(key);
		if (first === undefined) firstOf.set(key, index);
		return first;
	});
	const distinct = items.flatMap((_, index) =>
		duplicateOf[index] === undefined ? [index] : [],
	);
	const finished = new Map<
		number,
		McpReadOutcome<Omit<McpReadNoteResult, "epoch">>
	>();
	const results: (McpReadNotesItemResult | undefined)[] = items.map(
		() => undefined,
	);
	let nextRead = 0;
	let committed = 0;
	let budgetUsed = 0;
	let exhaustedFrom = Number.POSITIVE_INFINITY;
	let fatal: FileFailure | undefined;
	let epoch: string | undefined;
	let reads = 0;
	/** Account finished reads in input order and mark the first item past the content budget. */
	const commit = () => {
		for (; committed < distinct.length; committed += 1) {
			const index = distinct[committed] ?? 0;
			const item = items[index];
			if (item === undefined) continue;
			if (index >= exhaustedFrom) {
				results[index] = {
					index,
					path: item.path,
					ok: false,
					code: "batch_budget_exceeded",
				};
				continue;
			}
			const outcome = finished.get(index);
			if (outcome === undefined) return;
			finished.delete(index);
			if (!outcome.ok) {
				results[index] = batchItemFailure(index, item.path, outcome.failure);
				continue;
			}
			const bytes = utf8Length(outcome.value.content ?? "");
			if (budgetUsed + bytes > NOTE_QUERY_LIMITS.batchContentBytes) {
				exhaustedFrom = index;
				committed -= 1;
				continue;
			}
			budgetUsed += bytes;
			epoch ??= outcome.epoch;
			const { path: _path, ...value } = outcome.value;
			results[index] = { index, path: item.path, ok: true, ...value };
		}
	};
	/** Take distinct items in order and run one read at a time until none remain. */
	const worker = async () => {
		while (fatal === undefined) {
			const position = nextRead;
			nextRead += 1;
			const index = distinct[position];
			const item = index === undefined ? undefined : items[index];
			if (index === undefined || item === undefined) return;
			if (index >= exhaustedFrom) {
				commit();
				continue;
			}
			reads += 1;
			const outcome = await readMcpNote(
				gateway,
				identity,
				{ ...item, include_url: input.include_url },
				store,
				signal,
				publicWorkerOrigin,
			);
			const owner = outcome.owner;
			if (owner !== undefined)
				await settleReadAdmission(() => owner.finish("settled"));
			if (!outcome.ok && BATCH_FATAL_FAILURES.has(outcome.failure.kind)) {
				fatal ??= outcome.failure as FileFailure;
				return;
			}
			finished.set(index, outcome);
			commit();
		}
	};
	const settled = await Promise.allSettled(
		Array.from(
			{ length: Math.min(NOTE_QUERY_LIMITS.batchConcurrency, distinct.length) },
			worker,
		),
	);
	const rejected = settled.find((result) => result.status === "rejected");
	if (rejected !== undefined) throw rejected.reason;
	if (fatal !== undefined) return { ok: false, failure: fatal, reads };
	commit();
	if (epoch === undefined) {
		const current = await currentMcpEpoch(gateway, identity);
		if (!current.ok) return { ok: false, failure: current.failure, reads };
		epoch = current.epoch;
	}
	return {
		ok: true,
		epoch,
		value: {
			items: items.map((item, index) => {
				const first = duplicateOf[index];
				if (first !== undefined)
					return { index, path: item.path, duplicate_of: first };
				return (
					results[index] ?? {
						index,
						path: item.path,
						ok: false,
						code: "internal_error",
					}
				);
			}),
		},
		owner: createMcpReadOwner(
			"settled",
			async () => {},
			async () => ({ ok: true }),
		),
		reads,
	};
}
