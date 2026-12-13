import type {
	AuthorizationContext,
	VaultSearchRequest,
	VaultSearchResult,
} from "@vaultwire/protocol";
import {
	EMPTY_PAYLOAD_HASH,
	formatETag,
	VaultSearchRequestSchema,
	VaultSearchResultSchema,
} from "@vaultwire/protocol";
import { prepareOperation } from "@worker/application/admission";
import {
	confirmSearchMatches,
	isFilteredSearch,
	SEARCH_SCAN_BYTE_LIMIT,
	SEARCH_SCAN_CANDIDATE_LIMIT,
} from "@worker/application/search-filters";
import type { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import { assertPolicyInTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	files,
	meta,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, eq, or, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Drizzle mapping for the existing FTS5 table at its engine-specific seam. */
const filesFts = sqliteTable("files_fts", {
	path: text("path"),
	content: text("content"),
});

/** Confirmation scan budgets of one filtered search. */
export type SearchScanLimits = Readonly<{
	/** Most FTS candidates confirmed before the scan stops. */
	candidateLimit: number;
	/** Most UTF-8 bytes of candidate bodies read before the scan stops. */
	byteLimit: number;
}>;

/**
 * Distinct literal terms of a search request in first-seen order: the scalar query as one term,
 * or the query list without exact duplicate strings.
 */
function searchTerms(query: VaultSearchRequest["query"]): string[] {
	return typeof query === "string" ? [query] : [...new Set(query)];
}

/**
 * Build one FTS5 expression from literal terms. Each term becomes one phrase with its internal
 * `"` doubled, and the server joins the phrases with ` OR `. A term therefore cannot add an FTS
 * operator, and a single term gives the exact phrase of the scalar search.
 */
function ftsExpression(terms: readonly string[]): string {
	return terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR ");
}

/** Select literal FTS results and matching coverage in one synchronous SQLite transaction. */
export class SqliteSearchStore {
	private readonly db;

	/**
	 * Bind native storage and the existing admission authority.
	 * `limits` lowers the filtered-search scan budgets for tests. Production uses the defaults.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly admissions: SqliteAdmissionAuthority,
		private readonly limits: SearchScanLimits = {
			candidateLimit: SEARCH_SCAN_CANDIDATE_LIMIT,
			byteLimit: SEARCH_SCAN_BYTE_LIMIT,
		},
	) {
		this.db = drizzle(storage, { schema: { ...vaultSchema, filesFts } });
	}

	/** Return ranked bounded results after current policy and ticket checks. */
	async search(
		context: AuthorizationContext,
		request: VaultSearchRequest,
		admissionId: string,
	): Promise<VaultSearchResult> {
		const parsed = VaultSearchRequestSchema.parse(request);
		const terms = searchTerms(parsed.query);
		const list = typeof parsed.query !== "string";
		const operation = await prepareOperation(context, {
			op: "read",
			paths: [],
			precondition: { kind: "none" },
			payload_hash: EMPTY_PAYLOAD_HASH,
			size: 0,
		});
		return this.db.transaction((tx) => {
			this.admissions.assertActiveTicketInTransaction(
				tx,
				context,
				operation,
				admissionId,
			);
			assertPolicyInTransaction(tx, context, {
				client_id: context.client_id,
				descriptor: {
					op: "read",
					paths: [],
					precondition: { kind: "none" },
				},
				descriptorFingerprint: "",
			});
			const epoch = tx
				.select({ value: meta.value })
				.from(meta)
				.where(eq(meta.key, "epoch"))
				.all()[0]?.value;
			if (!epoch) throw new Error("Missing vault epoch");
			const phrase = ftsExpression(terms);
			const filtered = isFilteredSearch(parsed);
			const confirmed = filtered
				? this.confirmCandidates(tx, parsed, terms, list, phrase, epoch)
				: undefined;
			// SQLite lower folds ASCII extension letters to match the protocol classifier.
			const rows = confirmed
				? []
				: tx
						.select({
							path: files.path,
							rev: files.rev,
							snippet: sql<string>`substr(snippet(${filesFts}, 1, '', '', '…', 64), 1, 1024)`,
							score: sql<number>`bm25(${filesFts})`,
						})
						.from(filesFts)
						.innerJoin(files, eq(files.path, filesFts.path))
						.where(
							and(
								sql`${filesFts} MATCH ${phrase}`,
								eq(files.deleted, 0),
								eq(files.kind, "text"),
								sql`substr(lower(${files.path}), -3) = '.md'`,
							),
						)
						.orderBy(sql`bm25(${filesFts})`, sql`${files.path} COLLATE BINARY`)
						.limit(parsed.limit)
						.all();
			const indexed =
				tx
					.select({ count: sql<number>`count(*)` })
					.from(filesFts)
					.innerJoin(files, eq(files.path, filesFts.path))
					.where(
						and(
							eq(files.deleted, 0),
							eq(files.kind, "text"),
							sql`substr(lower(${files.path}), -3) = '.md'`,
						),
					)
					.all()[0]?.count ?? 0;
			const large =
				tx
					.select({ count: sql<number>`count(*)` })
					.from(files)
					.where(
						and(
							eq(files.deleted, 0),
							eq(files.kind, "blob"),
							sql`${files.size} > 1000000`,
							sql`substr(lower(${files.path}), -3) = '.md'`,
						),
					)
					.all()[0]?.count ?? 0;
			return VaultSearchResultSchema.parse({
				epoch,
				results:
					confirmed?.results ??
					rows.map((row) => ({
						path: row.path,
						etag: formatETag(epoch, row.rev),
						snippet: row.snippet,
						score: row.score,
						...(list ? { matched_query: null } : {}),
					})),
				indexed_files: indexed,
				unindexed_large_files: large,
				...(confirmed ? { scan_limited: confirmed.scanLimited } : {}),
			});
		});
	}

	/**
	 * Confirm FTS candidates in bm25 order, one body at a time, until the result is full.
	 * The FTS expression of all terms and the path prefixes select one ranked candidate stream.
	 * With two or more terms, one membership statement per term finds which of the first
	 * `candidateLimit` candidates the term matches in FTS; a term that is not a member of a
	 * candidate is absent there and never reaches the fold. The member terms, in input order, then
	 * pass the whole-word and scope checks in one JavaScript fold of the body. The first confirmed
	 * term gives the hit, its snippet, its heading, and, for a list, `matched_query`. With no
	 * confirmed term, an undecided member term keeps the candidate with the FTS snippet of the
	 * combined expression and, when asked, a null heading; for a list `matched_query` is null.
	 * A candidate whose terms are all rejected or absent drops. All terms share the candidate and
	 * byte budget. The scan stops at either budget and then reports `scanLimited`, because unread
	 * candidates can still match.
	 */
	private confirmCandidates(
		tx: Parameters<Parameters<typeof this.db.transaction>[0]>[0],
		request: VaultSearchRequest,
		terms: readonly string[],
		list: boolean,
		phrase: string,
		epoch: string,
	) {
		const prefixes: SQL[] = (request.prefix ?? []).map(
			(prefix) => sql`instr(${files.path}, ${prefix}) = 1`,
		);
		const candidates = tx
			.select({
				rowid: sql<number>`${filesFts}.rowid`,
				path: files.path,
				rev: files.rev,
				size: files.size,
				score: sql<number>`bm25(${filesFts})`,
			})
			.from(filesFts)
			.innerJoin(files, eq(files.path, filesFts.path))
			.where(
				and(
					sql`${filesFts} MATCH ${phrase}`,
					eq(files.deleted, 0),
					eq(files.kind, "text"),
					sql`substr(lower(${files.path}), -3) = '.md'`,
					prefixes.length > 0 ? or(...prefixes) : undefined,
				),
			)
			.orderBy(sql`bm25(${filesFts})`, sql`${files.path} COLLATE BINARY`)
			.limit(this.limits.candidateLimit + 1)
			.all();
		const members = this.termMembers(
			tx,
			terms,
			candidates
				.slice(0, this.limits.candidateLimit)
				.map((candidate) => candidate.rowid),
		);
		const options = {
			wholeWord: request.whole_word === true,
			scope: request.scope ?? "all",
			includeHeading: request.include_heading === true,
		};
		const results: VaultSearchResult["results"] = [];
		let scannedBytes = 0;
		for (const [index, candidate] of candidates.entries()) {
			if (results.length >= request.limit) break;
			if (
				index >= this.limits.candidateLimit ||
				scannedBytes + candidate.size > this.limits.byteLimit
			)
				return { results, scanLimited: true };
			scannedBytes += candidate.size;
			const path = candidate.path;
			if (path === null) continue;
			const content = tx
				.select({ content: files.content })
				.from(files)
				.where(eq(files.path, path))
				.all()[0]?.content;
			if (content === null || content === undefined) continue;
			const memberTerms =
				members === undefined
					? terms
					: terms.filter((term) => members.get(term)?.has(candidate.rowid));
			const matches = confirmSearchMatches(content, memberTerms, options);
			const hit = {
				path,
				etag: formatETag(epoch, candidate.rev),
				score: candidate.score,
			};
			const confirmedIndex = matches.findIndex(
				(match) => match.status === "match",
			);
			const match = matches[confirmedIndex];
			if (match?.status === "match") {
				const { status: _status, ...confirmed } = match;
				results.push({
					...hit,
					...confirmed,
					...(list ? { matched_query: memberTerms[confirmedIndex] } : {}),
				});
				continue;
			}
			if (!matches.some((outcome) => outcome.status === "undecided")) continue;
			// The JavaScript fold found no occurrence of a member term, so it cannot judge this FTS
			// hit. Keep it with the FTS snippet, and with a null heading because no match offset is
			// known.
			results.push({
				...hit,
				snippet: this.ftsSnippet(tx, phrase, path),
				...(options.includeHeading ? { heading: null } : {}),
				...(list ? { matched_query: null } : {}),
			});
		}
		return { results, scanLimited: false };
	}

	/**
	 * Return, for each term, the FTS rowids among `rowids` that the term matches, with one
	 * two-parameter statement per term in the caller's transaction. Return undefined for a single
	 * term, because every candidate of the stream is then a member and no statement is needed.
	 */
	private termMembers(
		tx: Parameters<Parameters<typeof this.db.transaction>[0]>[0],
		terms: readonly string[],
		rowids: readonly number[],
	): ReadonlyMap<string, ReadonlySet<number>> | undefined {
		if (terms.length < 2) return undefined;
		const candidates = JSON.stringify(rowids);
		const members = new Map<string, ReadonlySet<number>>();
		for (const term of terms) {
			const rows = tx.all<{ rowid: number }>(
				sql`SELECT rowid FROM files_fts WHERE files_fts MATCH ${ftsExpression([term])} AND rowid IN (SELECT value FROM json_each(${candidates}))`,
			);
			members.set(term, new Set(rows.map((row) => row.rowid)));
		}
		return members;
	}

	/** Return the bounded FTS snippet of one candidate path for the current FTS expression. */
	private ftsSnippet(
		tx: Parameters<Parameters<typeof this.db.transaction>[0]>[0],
		phrase: string,
		path: string,
	): string {
		return (
			tx
				.select({
					snippet: sql<string>`substr(snippet(${filesFts}, 1, '', '', '…', 64), 1, 1024)`,
				})
				.from(filesFts)
				.where(and(sql`${filesFts} MATCH ${phrase}`, eq(filesFts.path, path)))
				.all()[0]?.snippet ?? ""
		);
	}
}
