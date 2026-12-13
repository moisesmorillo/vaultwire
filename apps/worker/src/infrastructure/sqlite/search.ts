import type {
	AuthorizationContext,
	SearchRequest,
	SearchResult,
} from "@vaultwire/protocol";
import {
	EMPTY_PAYLOAD_HASH,
	formatETag,
	SearchRequestSchema,
	SearchResultSchema,
} from "@vaultwire/protocol";
import { prepareOperation } from "@worker/application/admission";
import {
	confirmSearchMatch,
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
		request: SearchRequest,
		admissionId: string,
	): Promise<SearchResult> {
		const parsed = SearchRequestSchema.parse(request);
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
			const phrase = `"${parsed.query.replaceAll('"', '""')}"`;
			const filtered = isFilteredSearch(parsed);
			const confirmed = filtered
				? this.confirmCandidates(tx, parsed, phrase, epoch)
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
			return SearchResultSchema.parse({
				epoch,
				results:
					confirmed?.results ??
					rows.map((row) => ({
						path: row.path,
						etag: formatETag(epoch, row.rev),
						snippet: row.snippet,
						score: row.score,
					})),
				indexed_files: indexed,
				unindexed_large_files: large,
				...(confirmed ? { scan_limited: confirmed.scanLimited } : {}),
			});
		});
	}

	/**
	 * Confirm FTS candidates in bm25 order, one body at a time, until the result is full.
	 * The FTS phrase and the path prefixes select candidates. Each body then passes the
	 * whole-word and scope checks in JavaScript. Only a rejection of found occurrences drops a
	 * candidate. A candidate where the fold finds no occurrence stays, with the FTS snippet and,
	 * when asked, a null heading. The scan stops at the candidate or byte budget and then reports
	 * `scanLimited`, because unread candidates can still match.
	 */
	private confirmCandidates(
		tx: Parameters<Parameters<typeof this.db.transaction>[0]>[0],
		request: SearchRequest,
		phrase: string,
		epoch: string,
	) {
		const prefixes: SQL[] = (request.prefix ?? []).map(
			(prefix) => sql`instr(${files.path}, ${prefix}) = 1`,
		);
		const candidates = tx
			.select({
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
		const options = {
			wholeWord: request.whole_word === true,
			scope: request.scope ?? "all",
			includeHeading: request.include_heading === true,
		};
		const results: SearchResult["results"] = [];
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
			const match = confirmSearchMatch(content, request.query, options);
			if (match.status === "rejected") continue;
			const hit = {
				path,
				etag: formatETag(epoch, candidate.rev),
				score: candidate.score,
			};
			if (match.status === "match") {
				const { status: _status, ...confirmed } = match;
				results.push({ ...hit, ...confirmed });
				continue;
			}
			// The JavaScript fold found no occurrence, so it cannot judge this FTS hit. Keep it
			// with the FTS snippet, and with a null heading because no match offset is known.
			results.push({
				...hit,
				snippet: this.ftsSnippet(tx, phrase, path),
				...(options.includeHeading ? { heading: null } : {}),
			});
		}
		return { results, scanLimited: false };
	}

	/** Return the bounded FTS snippet of one candidate path for the current phrase. */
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
