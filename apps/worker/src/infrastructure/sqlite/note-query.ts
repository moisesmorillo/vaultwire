import type {
	AuthorizationContext,
	NoteQueryRequest,
	NoteQueryResponse,
} from "@vaultwire/protocol";
import {
	EMPTY_PAYLOAD_HASH,
	NOTE_QUERY_LIMITS,
	NoteQueryRequestSchema,
	NoteQueryResponseSchema,
} from "@vaultwire/protocol";
import { prepareOperation } from "@worker/application/admission";
import {
	decodeQueryCursor,
	type QueryScanLimits,
	type QueryScanRow,
	queryFingerprint,
	runNoteQuery,
} from "@worker/application/note-query";
import type { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import { assertPolicyInTransaction } from "@worker/infrastructure/sqlite/admission";
import { meta, vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/**
 * Characters after a candidate closing marker that a head keeps. They cover trailing spaces and
 * the line terminator of the closing line.
 */
const CLOSE_LINE_SLACK = 32;

/**
 * Scan of live Markdown rows in path order with their frontmatter head only.
 *
 * A text row whose content starts with `---` returns the prefix up to the first candidate closing
 * line (`\n---` or `\n...`) plus `CLOSE_LINE_SLACK` characters. Without a candidate inside the
 * window, the head is the first 65,540 characters. Other text rows and blob rows return no head.
 * `head_end` is the requested head length in SQLite characters (code points). `whole` is 1 when
 * the note has at most `head_end` characters, so the head is the whole note. It counts only the
 * first `head_end + 1` characters. JavaScript string lengths count UTF-16 units and are never
 * compared with these counts. The body after the head never leaves SQLite. The prefix test is `instr(path, ?) = 1`, without
 * `LIKE`. An empty prefix matches every path.
 */
const SCAN_SQL = `
SELECT path, rev, size, updated_at, kind,
  CASE WHEN kind = 'text' AND substr(content, 1, 3) = '---'
    THEN substr(content, 1, head_end) END AS head,
  CASE WHEN kind = 'text' AND substr(content, 1, 3) = '---'
    THEN length(substr(content, 1, head_end + 1)) <= head_end ELSE 1 END AS whole
FROM (
  SELECT path, rev, size, updated_at, kind, content,
    CASE WHEN kind = 'text' AND substr(content, 1, 3) = '---' THEN
      min(
        ${NOTE_QUERY_LIMITS.frontmatterWindow},
        min(
          coalesce(nullif(instr(substr(content, 4, ${NOTE_QUERY_LIMITS.frontmatterWindow - 3}), char(10) || '---'), 0), ${NOTE_QUERY_LIMITS.frontmatterWindow}),
          coalesce(nullif(instr(substr(content, 4, ${NOTE_QUERY_LIMITS.frontmatterWindow - 3}), char(10) || '...'), 0), ${NOTE_QUERY_LIMITS.frontmatterWindow})
        ) + 3 + 4 + ${CLOSE_LINE_SLACK}
      )
    ELSE 0 END AS head_end
  FROM files
  WHERE deleted = 0
    AND substr(lower(path), -3) = '.md'
    AND instr(path, ?) = 1
)
ORDER BY path`;

/**
 * Longer head of one note: its first 65,540 characters. `whole` is 1 when the note has at most
 * 65,540 characters, counted by SQLite over the first 65,541 characters only.
 */
const WINDOW_SQL = `SELECT substr(content, 1, ${NOTE_QUERY_LIMITS.frontmatterWindow}) AS head, length(substr(content, 1, ${NOTE_QUERY_LIMITS.frontmatterWindow + 1})) <= ${NOTE_QUERY_LIMITS.frontmatterWindow} AS whole FROM files WHERE path = ? AND deleted = 0 AND kind = 'text'`;

/** One raw scan row as SQLite returns it. */
type ScanRecord = {
	/** Canonical path. */
	path: string;
	/** Current revision. */
	rev: number;
	/** Stored UTF-8 size. */
	size: number;
	/** Update time in Unix milliseconds. */
	updated_at: number;
	/** Storage kind. */
	kind: string;
	/** Frontmatter head or null. */
	head: string | null;
	/** 1 when the head is the whole note, counted in SQLite characters. */
	whole: number;
};

/** Select structured query pages over the authoritative `files` table in one transaction. */
export class SqliteNoteQueryStore {
	private readonly db;

	/**
	 * Bind native storage and the existing admission authority.
	 * `limits` lowers the scan byte budget for tests. Production uses the default.
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly admissions: SqliteAdmissionAuthority,
		private readonly limits: QueryScanLimits = {
			scanBytes: NOTE_QUERY_LIMITS.scanBytes,
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Return one query page after current policy and ticket checks.
	 *
	 * The scan runs synchronously inside one SQLite transaction, so it sees one consistent
	 * snapshot. It iterates the SQL cursor row by row and never materializes the row set. A cursor
	 * from another query, or text that does not decode, returns `invalid_request`. A cursor from
	 * another epoch returns `epoch_mismatch` with the current epoch.
	 */
	async query(
		context: AuthorizationContext,
		request: NoteQueryRequest,
		admissionId: string,
	): Promise<NoteQueryResponse> {
		const parsed = NoteQueryRequestSchema.parse(request);
		const operation = await prepareOperation(context, {
			op: "read",
			paths: [],
			precondition: { kind: "none" },
			payload_hash: EMPTY_PAYLOAD_HASH,
			size: 0,
		});
		const fingerprint = await queryFingerprint(parsed);
		const cursor =
			parsed.cursor === undefined
				? undefined
				: decodeQueryCursor(parsed.cursor);
		return this.db.transaction((tx) => {
			this.admissions.assertActiveTicketInTransaction(
				tx,
				context,
				operation,
				admissionId,
			);
			assertPolicyInTransaction(tx, context, {
				client_id: context.client_id,
				descriptor: { op: "read", paths: [], precondition: { kind: "none" } },
				descriptorFingerprint: "",
			});
			const values = new Map(
				tx
					.select({ key: meta.key, value: meta.value })
					.from(meta)
					.where(inArray(meta.key, ["epoch", "head_seq"]))
					.all()
					.map((row) => [row.key, row.value]),
			);
			const epoch = values.get("epoch");
			if (!epoch) throw new Error("Missing vault epoch");
			const headSeq = Number(values.get("head_seq") ?? "0");
			if (parsed.cursor !== undefined) {
				if (cursor === undefined || cursor.fingerprint !== fingerprint)
					return { ok: false, failure: { kind: "invalid_request" } };
				if (cursor.epoch !== epoch)
					return {
						ok: false,
						failure: { kind: "epoch_mismatch", current_epoch: epoch },
					};
			}
			const body = runNoteQuery(
				{
					request: parsed,
					epoch,
					headSeq,
					fingerprint,
					...(cursor === undefined ? {} : { cursor }),
				},
				{
					rows: this.scanRows(parsed.prefix ?? ""),
					readWindow: (path) => this.readWindow(path),
				},
				this.limits,
			);
			return NoteQueryResponseSchema.parse({ ok: true, body });
		});
	}

	/** Yield live Markdown rows under the prefix in path order from one open SQL cursor. */
	private *scanRows(prefix: string): Generator<QueryScanRow> {
		for (const record of this.storage.sql.exec<ScanRecord>(SCAN_SQL, prefix)) {
			const head = record.head;
			yield {
				path: record.path,
				rev: record.rev,
				size: record.size,
				updated_at: record.updated_at,
				kind: record.kind === "blob" ? "blob" : "text",
				head,
				complete: record.whole === 1,
			};
		}
	}

	/** Read the first 65,540 characters of one live text note. */
	private readWindow(path: string): { head: string; complete: boolean } {
		const window = this.storage.sql
			.exec<{ head: string; whole: number }>(WINDOW_SQL, path)
			.toArray()[0];
		return { head: window?.head ?? "", complete: (window?.whole ?? 1) === 1 };
	}
}
