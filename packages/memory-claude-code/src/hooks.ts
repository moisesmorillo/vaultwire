/**
 * Claude Code hook handlers. Each handler maps one hook payload to one core call and to the
 * hook JSON output. A handler never blocks the host: it gives no `decision`, and every
 * failure gives no output.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { hostMarkerDirectory, markHost } from "@memory-claude-code/host-marker";
import type { SessionKeyResult } from "@memory-claude-code/host-process";
import {
	inheritedDirectory,
	readInheritedRecord,
	refreshInherited,
	startForkRecord,
} from "@memory-claude-code/inherited";
import {
	bashRun,
	type HookEventName,
	type HookPayload,
	HookPayloadSchema,
} from "@memory-claude-code/payloads";
import {
	automaticRecall,
	checkResident,
	enrollCommand,
	handOffStaged,
	hasStrandedEntries,
	type MemoryRuntime,
	observeTest,
	openMissedTurn,
	PREPARE_BUDGET_MS,
	prepareSession,
	type RetryRequest,
	type SessionContext,
	takeSendReport,
	trackPendingWork,
	workRecall,
} from "@vaultwire/memory-core";

/** Notice when no Claude Code process is found above the hook process. */
export const NO_HOST_NOTICE =
	"Vaultwire memory is off: host session not found. The plugin found no Claude Code process above its hook, so it cannot share state with its memory tools.";

/** Host session IDs that can name a notice marker file. */
const MARKER_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** Age after which a notice marker is removed, in milliseconds: 30 days. */
export const NOTICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Most notice markers that one hook run checks for removal, so a hook stays fast. */
export const MAX_PRUNED_NOTICES = 32;

/** Enroll command text when the program path needs a shell escape. */
const FALLBACK_ENROLL_COMMAND = 'node "<plugin folder>/dist/cli.js" enroll';

/**
 * Enroll command of the plugin program bundle at `programPath`, built with the core
 * `enrollCommand`. A path that the core refuses, such as one with a `"`, gives a fixed text
 * with a placeholder, so the hook never fails for an unusual plugin folder.
 */
export function pluginEnrollCommand(programPath: string): string {
	try {
		return enrollCommand(programPath);
	} catch {
		return FALLBACK_ENROLL_COMMAND;
	}
}

/** Hook JSON output that Claude Code reads from standard output on exit 0. */
export interface HookOutput {
	/** Warning text that Claude Code shows to the user. */
	systemMessage?: string;
	/** Context for the model. */
	hookSpecificOutput?: {
		hookEventName: "UserPromptSubmit" | "PostToolUseFailure";
		additionalContext: string;
	};
}

/** Side effects and host values of one hook process. */
export interface HookEnvironment {
	/** Core runtime. */
	runtime: MemoryRuntime;
	/** Session key of this Claude Code process, or why it has none. Without a key, memory is off. */
	session: SessionKeyResult;
	/** Process entry on the runtime's monotonic clock, the start of the recall deadline. */
	startedAt: number;
	/** Enroll command of this plugin, which the enroll notice names. */
	enrollCommand: string;
	/** Start the detached retry process of this plugin in `cwd`. It returns at once. */
	startRetry: (request: RetryRequest, cwd: string) => void;
	/** Turn ID when the payload has no `prompt_id`. Defaults to a random UUID. */
	turnId?: () => string;
	/**
	 * Claude Code config directory that holds the transcripts. Defaults to
	 * `$CLAUDE_CONFIG_DIR`, else `~/.claude`. Tests set it.
	 */
	claudeConfigDir?: string;
	/** Waits of the {@link PROMPT_CHECK} event. Tests set short ones. */
	checkLimits?: { firstMs?: number; nextMs?: number };
}

/**
 * Name of the check that runs as a command hook beside the prompt event of the memory server.
 * It reads the same `UserPromptSubmit` payload.
 */
export const PROMPT_CHECK = "PromptCheck";

/** Hook events that this plugin handles. */
const HANDLED_EVENTS: ReadonlySet<string> = new Set<HookEventName>([
	"SessionStart",
	"UserPromptSubmit",
	"Stop",
	"PostToolUse",
	"PostToolUseFailure",
]);

/** Parse `input` as JSON, or `undefined` for malformed text. */
function parseJson(input: string): unknown {
	try {
		return JSON.parse(input);
	} catch {
		return undefined;
	}
}

/** Output that shows `notice` to the user and gives it to the model as context. */
function noticeOutput(notice: string): HookOutput {
	return {
		systemMessage: notice,
		hookSpecificOutput: {
			hookEventName: "UserPromptSubmit",
			additionalContext: notice,
		},
	};
}

/** Add `lines` to the user text of `output`. The model does not get them. */
function withUserLines(
	output: HookOutput | undefined,
	...lines: Array<string | undefined>
): HookOutput | undefined {
	const text = [output?.systemMessage, ...lines]
		.filter((line) => line !== undefined)
		.join(" ");
	return text === "" ? output : { ...output, systemMessage: text };
}

/** Name of the file that keeps where the next prune starts. Markers never start with a dot. */
const PRUNE_CURSOR = ".prune-cursor";

/** Folder of the notice markers in the state directory of `runtime`. */
function noticeDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "claude-code", "notices");
}

/**
 * Remove notice markers, inherited records and host markers older than {@link NOTICE_TTL_MS}. Each folder
 * has its own prune cursor ({@link pruneFolder}). Every failure is ignored.
 */
async function pruneNotices(runtime: MemoryRuntime): Promise<void> {
	await pruneFolder(runtime, noticeDirectory(runtime));
	await pruneFolder(runtime, inheritedDirectory(runtime));
	await pruneFolder(runtime, hostMarkerDirectory(runtime));
}

/**
 * Remove files of `directory` older than {@link NOTICE_TTL_MS}. It checks at most
 * {@link MAX_PRUNED_NOTICES} files per run, in name order, from a cursor that the previous
 * run stored. So each run goes on where the last one stopped, and every file is reached.
 * Names that start with a dot, such as the cursor and temporary files, never count. Every
 * failure is ignored.
 */
async function pruneFolder(
	runtime: MemoryRuntime,
	directory: string,
): Promise<void> {
	const cursorPath = join(directory, PRUNE_CURSOR);
	const names = (await readdir(directory).catch(() => [] as string[]))
		.filter((name) => !name.startsWith("."))
		.sort();
	if (names.length === 0) return;
	const stored = Number(await readFile(cursorPath, "utf8").catch(() => "0"));
	const start = Number.isSafeInteger(stored) && stored >= 0 ? stored : 0;
	const cutoff = runtime.now() - NOTICE_TTL_MS;
	const count = Math.min(MAX_PRUNED_NOTICES, names.length);
	let kept = 0;
	for (let offset = 0; offset < count; offset += 1) {
		const name = names[(start + offset) % names.length] ?? "";
		const path = join(directory, name);
		const info = await stat(path).catch(() => undefined);
		if (info?.isFile() && info.mtimeMs < cutoff)
			await unlink(path).catch(() => {});
		else kept += 1;
	}
	const remaining = names.length - (count - kept);
	const next = remaining === 0 ? 0 : (start + kept) % remaining;
	await writeFile(cursorPath, String(next), { mode: 0o600 }).catch(() => {});
}

/**
 * True the first time that it runs for `hostSessionId`. A `0600` marker file in
 * `<state>/claude-code/notices` records the notice, created with the exclusive flag, so two
 * hooks cannot both show it. An ID that cannot name a file, or a write failure, gives false.
 * Each call also removes old markers ({@link pruneNotices}).
 */
async function firstNotice(
	runtime: MemoryRuntime,
	hostSessionId: string,
): Promise<boolean> {
	if (!MARKER_ID_PATTERN.test(hostSessionId)) return false;
	const directory = noticeDirectory(runtime);
	try {
		await mkdir(directory, { recursive: true, mode: 0o700 });
		await pruneNotices(runtime);
		await writeFile(join(directory, hostSessionId), "", {
			flag: "wx",
			mode: 0o600,
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Handle one hook event. `event` is the event name from the hook command line. The payload
 * `hook_event_name` must be the same, so a wrong hook entry does nothing. Returns the hook
 * output, or `undefined` for no output. It never throws: malformed input, an unknown event or a
 * core failure give `undefined`. Without a session key, other events do nothing, and
 * `UserPromptSubmit` shows {@link NO_HOST_NOTICE} once per host session only when the process
 * table shows no Claude Code process. A failed `ps` shows nothing and keeps the notice for later.
 * {@link PROMPT_CHECK} takes a `UserPromptSubmit` payload and only checks the memory server.
 */
export async function handleHook(
	event: string,
	input: string,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const check = event === PROMPT_CHECK;
	const name = check ? "UserPromptSubmit" : event;
	if (!HANDLED_EVENTS.has(name)) return undefined;
	const parsed = HookPayloadSchema.safeParse(parseJson(input));
	if (!parsed.success || parsed.data.hook_event_name !== name) return undefined;
	try {
		const { session } = environment;
		if (!session.ok) {
			if (event === "Stop") await pruneNotices(environment.runtime);
			return name === "UserPromptSubmit" &&
				session.reason === "claude_process" &&
				(await firstNotice(environment.runtime, parsed.data.session_id))
				? noticeOutput(NO_HOST_NOTICE)
				: undefined;
		}
		const context = {
			sessionKey: session.key,
			hostSessionId: parsed.data.session_id,
			cwd: parsed.data.cwd,
		};
		return check
			? await checkPrompt(parsed.data, context, environment)
			: await dispatch(parsed.data, context, environment);
	} catch {
		return undefined;
	}
}

/**
 * Record the recall blocks of earlier turns of the host session of `context`
 * ({@link refreshInherited}). It reads the transcript when the host session has no record, or
 * a pending one. A read record, a refused record, and the record of a fork that waits for
 * `Stop` stay as they are. So the first prompt after
 * a resume, a continue, a fork, a `/resume` or a `/clear` reads the transcript. A file that
 * does not exist yet or a read that cannot finish leaves a pending record, which the `Stop`
 * hook, the next prompt and `memory_propose` read again. A failed write is ignored:
 * `memory_propose` then finds no record and refuses. It never throws.
 */
async function recordInherited(
	transcriptPath: string | undefined,
	context: SessionContext,
	environment: HookEnvironment,
): Promise<void> {
	const { runtime } = environment;
	try {
		const record = await readInheritedRecord(
			runtime,
			context.sessionKey,
			context.hostSessionId,
		);
		if (
			record !== undefined &&
			(record.pending === null || record.wait_for_stop)
		)
			return;
		await refreshInherited(
			runtime,
			{
				sessionKey: context.sessionKey,
				hostSessionId: context.hostSessionId,
				transcriptPath,
				configDir: environment.claudeConfigDir,
			},
			runtime.monotonic ?? (() => performance.now()),
		);
	} catch {
		// The missing record makes memory_propose refuse, so a failure here fails closed.
	}
}

/**
 * Read a pending record again at the end of a turn, also the record of a fork that waits for
 * `Stop`. Without a record or with a final record, it does nothing: only the first prompt or
 * the `SessionStart` of a fork starts a record. It never throws.
 */
async function settleInherited(
	transcriptPath: string | undefined,
	context: SessionContext,
	environment: HookEnvironment,
): Promise<void> {
	const { runtime } = environment;
	try {
		const record = await readInheritedRecord(
			runtime,
			context.sessionKey,
			context.hostSessionId,
		);
		if (record === undefined || record.pending === null) return;
		await refreshInherited(
			runtime,
			{
				sessionKey: context.sessionKey,
				hostSessionId: context.hostSessionId,
				transcriptPath,
				configDir: environment.claudeConfigDir,
			},
			runtime.monotonic ?? (() => performance.now()),
		);
	} catch {
		// The pending record stays, so memory_propose keeps its refusal.
	}
}

/**
 * Prepare the session before its first prompt, within {@link PREPARE_BUDGET_MS} from the start
 * of the hook process. Claude Code waits for the hook before that prompt. In an enrolled
 * repository it then starts a retry process when a stopped session left staged entries.
 */
async function startSession(
	context: SessionContext,
	environment: HookEnvironment,
): Promise<void> {
	const { runtime, startedAt } = environment;
	const clock = runtime.monotonic ?? (() => performance.now());
	const prepared = await prepareSession(runtime, context, {
		budgetMs: startedAt + PREPARE_BUDGET_MS - clock(),
	});
	if (
		prepared !== "unbound" &&
		(await hasStrandedEntries(runtime, context.sessionKey))
	)
		environment.startRetry(
			{ kind: "stranded", sessionKey: context.sessionKey },
			context.cwd,
		);
}

/**
 * Check that the memory server opened the turn of this prompt, and give the user one line when
 * it did not (`checkResident`). A prompt without a `prompt_id` has no name to look for.
 */
async function checkPrompt(
	payload: HookPayload,
	context: SessionContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	if (payload.prompt_id === undefined) return undefined;
	const line = await checkResident(
		environment.runtime,
		context,
		payload.prompt_id,
		environment.checkLimits,
	);
	return withUserLines(undefined, line);
}

/** Run the core call of one parsed payload and build its output. */
async function dispatch(
	payload: HookPayload,
	context: SessionContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const { runtime } = environment;
	switch (payload.hook_event_name) {
		case "SessionStart": {
			await markHost(runtime, context.sessionKey);
			if (payload.source === "fork")
				await startForkRecord(
					runtime,
					context.sessionKey,
					context.hostSessionId,
					payload.transcript_path,
				);
			await startSession(context, environment);
			return undefined;
		}
		case "UserPromptSubmit": {
			const [outcome, , line] = await Promise.all([
				automaticRecall(runtime, {
					...context,
					turnId: payload.prompt_id ?? (environment.turnId ?? randomUUID)(),
					prompt: payload.prompt,
					startedAt: environment.startedAt,
					enrollCommand: environment.enrollCommand,
				}),
				recordInherited(payload.transcript_path, context, environment),
				takeSendReport(runtime, context.sessionKey),
			]);
			if (outcome.notice)
				return withUserLines(noticeOutput(outcome.notice), line);
			const output: HookOutput | undefined = outcome.context
				? {
						hookSpecificOutput: {
							hookEventName: "UserPromptSubmit",
							additionalContext: outcome.context,
						},
					}
				: undefined;
			return withUserLines(output, outcome.warning, line);
		}
		case "Stop": {
			// The user waits for this reply, so only the hand-off runs before it.
			await handOffStaged(runtime, context.sessionKey, (request) =>
				environment.startRetry(request, context.cwd),
			);
			trackPendingWork(
				settleInherited(payload.transcript_path, context, environment).then(
					() => pruneNotices(runtime),
				),
			);
			return undefined;
		}
		case "PostToolUse":
		case "PostToolUseFailure": {
			// The prompt event of this turn can come before the memory server is ready.
			if (
				payload.prompt_id !== undefined &&
				(await openMissedTurn(runtime, context, payload.prompt_id))
			)
				await recordInherited(payload.transcript_path, context, environment);
			const failure = payload.hook_event_name === "PostToolUseFailure";
			const run = bashRun(
				payload.tool_name,
				payload.tool_input,
				failure ? undefined : payload.tool_response,
				failure ? payload.is_interrupt : undefined,
			);
			if (run === undefined) return undefined;
			const observed = observeTest(runtime, context, {
				...run,
				outcome: failure ? "fail" : "pass",
			});
			if (!failure || run.interrupted || run.background) {
				await observed;
				return undefined;
			}
			const [, outcome] = await Promise.all([
				observed,
				workRecall(runtime, {
					...context,
					command: run.command,
					output: payload.error ?? "",
					startedAt: environment.startedAt,
					enrollCommand: environment.enrollCommand,
				}),
			]);
			return withUserLines(
				outcome.context
					? {
							hookSpecificOutput: {
								hookEventName: "PostToolUseFailure",
								additionalContext: outcome.context,
							},
						}
					: undefined,
				outcome.warning,
			);
		}
	}
}
