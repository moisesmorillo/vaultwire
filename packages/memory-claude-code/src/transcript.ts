/**
 * Read of the Claude Code session transcript for the recall blocks of earlier turns.
 * `claude --resume`, `claude --continue` and `/resume` give a host session that the core sees
 * as new, so its state holds no recalled fingerprint. The transcript of that session still
 * holds the earlier reference blocks: in the `hook_additional_context` attachment of each
 * `UserPromptSubmit` and each `PostToolUseFailure`, and in each `memory_recall` tool result. This
 * module gives their core
 * fingerprints ({@link referenceFingerprints}), so the injected-fact check sees them.
 *
 * The transcript format is not documented. So the reader does not depend on the entry shape:
 * it checks every string of each line with a block tag. For large files it also parses the
 * other lines in the window to verify compaction. A block in a user prompt also counts. That
 * makes the check stricter, never weaker.
 *
 * Limits: the file must be `<config>/projects/<folder>/<session ID>.jsonl`, also after all
 * symlinks resolve, and a regular file. The reader opens it without following a symlink and
 * without a wait, and checks that the open file is the checked file. Every check fails closed
 * with a cause, and the module never throws.
 *
 * Two results tell the caller to read again later: `missing` (no file yet) and `retry` (the
 * read passed its deadline, or a partial last line holds a block tag). Claude Code writes the
 * file of a new process or of a fork after the first `UserPromptSubmit` hook (probe,
 * 2026-12-13). The file of a fork then holds the blocks of its parent.
 * @packageDocumentation
 */
import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { referenceFingerprints } from "@vaultwire/memory-core";

/** Largest transcript in bytes that needs no compaction boundary for a full scan. */
export const TRANSCRIPT_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Bytes in the last window of a larger transcript. A system compaction entry in this
 * window lets the reader omit older turns that are no longer in context verbatim.
 */
export const TRANSCRIPT_SCAN_BYTES = TRANSCRIPT_MAX_BYTES;

/** Longest line with a block tag that the reader parses: 4 MiB. A longer one gives `unverified`. */
export const TRANSCRIPT_LINE_BYTES = 4 * 1024 * 1024;

/** Longest time of one read, in milliseconds from its start. A longer read gives `retry`. */
export const TRANSCRIPT_READ_MS = 1_000;

/** Most distinct fingerprints of one transcript. More give `unverified`. */
export const MAX_INHERITED_FINGERPRINTS = 4096;

/** Bytes of one read. */
const CHUNK_BYTES = 64 * 1024;

/** Line feed byte. */
const LINE_FEED = 0x0a;

/** Deepest nesting of a parsed line that the string walk follows. */
const MAX_DEPTH = 64;

/** Session IDs that can name a transcript file: URL-safe characters, 8 to 128. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Opening tag of a reference block. JSON keeps these bytes as they are, so a line without them
 * holds no block.
 */
const BLOCK_TAG = Buffer.from("<vaultwire-memory-reference>", "utf8");

/**
 * Why the plugin cannot tell which recalled facts a host session holds. `memory_propose`
 * refuses with the cause.
 *
 * - `no_transcript`: the hook input has no `transcript_path`.
 * - `too_large`: the transcript exceeds {@link TRANSCRIPT_MAX_BYTES} and the window has no
 *   system compaction entry.
 * - `unverified`: the transcript fails a limit, does not parse, or has too many fingerprints.
 */
export const INHERIT_CAUSES = [
	"no_transcript",
	"too_large",
	"unverified",
] as const;

/** One cause of {@link INHERIT_CAUSES}. */
export type InheritCause = (typeof INHERIT_CAUSES)[number];

/** Location of one transcript. */
export interface TranscriptLocation {
	/** Claude Code config directory. The default is `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
	configDir?: string;
	/** `transcript_path` of the hook input. */
	transcriptPath: string | undefined;
	/** `session_id` of the hook input, which names the transcript file. */
	sessionId: string;
}

/** Clock of one read. */
export interface TranscriptReadOptions {
	/** Current time in milliseconds on a monotonic clock. */
	now: () => number;
	/** Longest time of the read in milliseconds. The default is {@link TRANSCRIPT_READ_MS}. */
	limitMs?: number;
}

/**
 * Result of one read:
 *
 * - `read`: the distinct fingerprints of every condition and learning in the reference blocks.
 * - `missing`: the file does not exist yet. Read it again later.
 * - `retry`: the read passed its deadline, or a partial last line holds a block tag. Read it
 *   again later.
 * - `refused`: the cause of a refusal for this session.
 */
export type TranscriptRecall =
	| { status: "read"; fingerprints: string[] }
	| { status: "missing" }
	| { status: "retry" }
	| { status: "refused"; cause: InheritCause };

/** Refusal with the `unverified` cause. */
const UNVERIFIED: TranscriptRecall = { status: "refused", cause: "unverified" };

/** Claude Code config directory from the environment, else `~/.claude`. */
function defaultConfigDir(): string {
	return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

/** A check failed: the read stops with `unverified`. */
class Unverified extends Error {}

/** The read cannot finish now: it stops with `retry`. */
class Retry extends Error {}

/** True for a file system error with code `ENOENT`. */
function isMissing(error: unknown): boolean {
	return (error as { code?: unknown } | null)?.code === "ENOENT";
}

/**
 * Open the transcript at `location` with every limit of this module. It gives `missing` when
 * the file does not exist yet. In the probe (2026-12-13), the file of a new process or of a
 * fork did not exist at its first `UserPromptSubmit` hook, and after `/clear` it did. It
 * throws {@link Unverified} for every other failed check.
 */
async function openTranscript(
	location: TranscriptLocation & { transcriptPath: string },
): Promise<{ handle: FileHandle; size: number } | "missing"> {
	const { transcriptPath, sessionId } = location;
	if (!SESSION_ID_PATTERN.test(sessionId)) throw new Unverified();
	const projects = resolve(
		location.configDir ?? defaultConfigDir(),
		"projects",
	);
	const path = resolve(transcriptPath);
	if (
		basename(path) !== `${sessionId}.jsonl` ||
		dirname(dirname(path)) !== projects
	)
		throw new Unverified();
	let checked: Awaited<ReturnType<typeof lstat>>;
	try {
		checked = await lstat(path);
	} catch (error) {
		if (isMissing(error)) return "missing";
		throw new Unverified();
	}
	if (!checked.isFile()) throw new Unverified();
	const [realProjects, realFile] = await Promise.all([
		realpath(projects),
		realpath(path),
	]).catch(() => {
		throw new Unverified();
	});
	if (dirname(dirname(realFile)) !== realProjects) throw new Unverified();
	const handle = await open(
		path,
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	).catch(() => {
		throw new Unverified();
	});
	try {
		const opened = await handle.stat();
		if (
			!opened.isFile() ||
			opened.dev !== checked.dev ||
			opened.ino !== checked.ino
		)
			throw new Unverified();
		return { handle, size: opened.size };
	} catch (error) {
		await handle.close();
		throw error instanceof Unverified ? error : new Unverified();
	}
}

/**
 * Complete lines of the last `limit` bytes of `handle`, last line first. The bytes after the
 * last line feed are a partial line, and they never come out. A partial line that holds a
 * block tag throws {@link Retry}, because a writer can still be at work on it. It checks the
 * clock before each read, and throws {@link Retry} after `deadline`.
 */
async function* linesBackward(
	handle: FileHandle,
	size: number,
	limit: number,
	now: () => number,
	deadline: number,
): AsyncGenerator<Buffer> {
	const floor = Math.max(0, size - limit);
	let end = size;
	// Start of the line that the later window began with. It ends without its line feed.
	let carry: Buffer = Buffer.alloc(0);
	// True until the scan passes the last line feed of the file.
	let inPartialTail = true;
	while (end > floor) {
		if (now() > deadline) throw new Retry();
		const start = Math.max(floor, end - CHUNK_BYTES);
		const chunk = Buffer.alloc(end - start);
		const { bytesRead } = await handle.read(chunk, 0, chunk.length, start);
		if (bytesRead !== chunk.length) throw new Unverified();
		const block = Buffer.concat([chunk, carry]);
		const lastFeed = block.lastIndexOf(LINE_FEED);
		if (inPartialTail && block.subarray(lastFeed + 1).includes(BLOCK_TAG))
			throw new Retry();
		if (lastFeed < 0) {
			// A partial tail can span windows, so keep it to find a tag that crosses a border.
			carry = inPartialTail ? block.subarray(0, BLOCK_TAG.length - 1) : block;
		} else {
			let lineEnd = inPartialTail ? lastFeed : block.length;
			inPartialTail = false;
			for (
				let feed =
					lineEnd === 0 ? -1 : block.lastIndexOf(LINE_FEED, lineEnd - 1);
				feed >= 0;
				feed = feed === 0 ? -1 : block.lastIndexOf(LINE_FEED, feed - 1)
			) {
				if (lineEnd > feed + 1) yield block.subarray(feed + 1, lineEnd);
				lineEnd = feed;
			}
			carry = block.subarray(0, lineEnd);
		}
		end = start;
	}
	if (inPartialTail || carry.length === 0) return;
	if (floor > 0) {
		// No preceding byte is available. Keep an aligned JSON object, not a cut line.
		try {
			const first: unknown = JSON.parse(carry.toString("utf8"));
			if (!first || typeof first !== "object" || Array.isArray(first)) return;
		} catch {
			return;
		}
	}
	yield carry;
}

/** Every string in `value`, depth first, to at most {@link MAX_DEPTH} levels. */
function* strings(value: unknown, depth = 0): Generator<string> {
	if (typeof value === "string") yield value;
	else if (depth >= MAX_DEPTH || typeof value !== "object" || value === null)
		return;
	else
		for (const item of Array.isArray(value) ? value : Object.values(value))
			yield* strings(item, depth + 1);
}

/**
 * Read the whole transcript through {@link TRANSCRIPT_MAX_BYTES}. For larger files, scan only
 * the last {@link TRANSCRIPT_SCAN_BYTES} bytes and skip a partial first line. A complete
 * system compaction entry admits all blocks in the window, even those before that entry.
 *
 * @returns The fingerprints, `missing`, `retry`, or a refusal with its cause. The deadline
 *   starts when the call starts. It never throws.
 */
export async function transcriptRecall(
	location: TranscriptLocation,
	options: TranscriptReadOptions,
): Promise<TranscriptRecall> {
	const deadline = options.now() + (options.limitMs ?? TRANSCRIPT_READ_MS);
	const { transcriptPath } = location;
	if (transcriptPath === undefined)
		return { status: "refused", cause: "no_transcript" };
	let file: Awaited<ReturnType<typeof openTranscript>>;
	try {
		file = await openTranscript({ ...location, transcriptPath });
	} catch {
		return UNVERIFIED;
	}
	if (file === "missing") return { status: "missing" };
	try {
		const windowed = file.size > TRANSCRIPT_MAX_BYTES;
		let compacted = false;
		const found = new Set<string>();
		for await (const line of linesBackward(
			file.handle,
			file.size,
			TRANSCRIPT_SCAN_BYTES,
			options.now,
			deadline,
		)) {
			const tagged = line.includes(BLOCK_TAG);
			if (!windowed && !tagged) continue;
			if (tagged && line.length > TRANSCRIPT_LINE_BYTES) return UNVERIFIED;
			const entry: unknown = JSON.parse(line.toString("utf8"));
			if (
				entry !== null &&
				typeof entry === "object" &&
				"type" in entry &&
				entry.type === "system" &&
				"subtype" in entry &&
				entry.subtype === "compact_boundary"
			)
				compacted = true;
			if (!tagged) continue;
			for (const text of strings(entry))
				for (const fingerprint of referenceFingerprints(text))
					found.add(fingerprint);
			if (found.size > MAX_INHERITED_FINGERPRINTS) return UNVERIFIED;
		}
		if (windowed && !compacted)
			return { status: "refused", cause: "too_large" };
		return { status: "read", fingerprints: [...found] };
	} catch (error) {
		return error instanceof Retry ? { status: "retry" } : UNVERIFIED;
	} finally {
		await file.handle.close();
	}
}
