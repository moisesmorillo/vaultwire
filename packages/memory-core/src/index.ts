/**
 * Public API of the shared memory core. Host wrappers (Claude Code, Codex, Pi) import only
 * this module, through the `@vaultwire/memory-core` package export.
 * @packageDocumentation
 */
export { type CliOutput, runCli } from "@memory-core/cli";
export {
	classifyTestRun,
	exitStatusCanBeMasked,
	MAX_TEST_COMMAND_BYTES,
	type TestRun,
	type TestRunRefusal,
} from "@memory-core/commands";
export { type DisconnectReport, disconnect } from "@memory-core/disconnect";
export {
	type EnrollResult,
	enroll,
	type GrantRevocation,
} from "@memory-core/enroll";
export {
	FLUSH_BUDGET_MS,
	type FlushReport,
	flushStaged,
	leftStaged,
	settlePendingFlush,
	trackPendingWork,
} from "@memory-core/flush";
export { referenceFingerprints } from "@memory-core/format";
export { importItem } from "@memory-core/import";
export { main } from "@memory-core/main";
export {
	claimNotice,
	type NoticeKind,
	noticeShown,
} from "@memory-core/notices";
export { settlePendingRefresh } from "@memory-core/oauth";
export {
	PREPARE_BUDGET_MS,
	type PrepareResult,
	prepareSession,
} from "@memory-core/prepare";
export {
	DEFAULT_ENROLL_COMMAND,
	enrollCommand,
	flushCommand,
	packageVersion,
} from "@memory-core/program";
export {
	type ObserveResult,
	observeTest,
	type ProposeRefusal,
	type ProposeResult,
	proposeCandidate,
} from "@memory-core/propose";
export {
	automaticRecall,
	type DeliberateOutcome,
	deliberateRecall,
	openMissedTurn,
	RECALL_DEADLINE_MS,
	type RecallOutcome,
	type RecallTurn,
	turnStarted,
} from "@memory-core/recall";
export {
	checkResident,
	createTokenKeeper,
	exitWithHost,
	HOST_EVENT_TOOL,
	LATE_START_NOTICE,
	type ResidentRuntime,
	residentRuntime,
	SERVER_MISSING_NOTICE,
	serveHostEvents,
	type TokenKeeper,
} from "@memory-core/resident";
export {
	handOffStaged,
	hasStrandedEntries,
	RETRY_BUDGET_MS,
	type RetryRequest,
	runRetryProcess,
	startRetryProcess,
	takeSendReport,
} from "@memory-core/retry";
export {
	recordRetryReport,
	takeRetryReport,
} from "@memory-core/retry-report";
export {
	defaultRuntime,
	type MemoryDirectories,
	type MemoryRuntime,
	resolveMemoryDirectories,
} from "@memory-core/runtime";
export {
	hostSessionOf,
	isSessionKey,
	type SessionContext,
	SessionNotFoundError,
	sessionWrittenAt,
	textFingerprint,
} from "@memory-core/session";
export { noteSkippedTurn } from "@memory-core/skipped-turn";
export { stagedSessionKeys } from "@memory-core/staging";
export {
	MEMORY_IMPORT_TOOL,
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
	MEMORY_SERVER_INSTRUCTIONS,
	MemoryRecallToolInputSchema,
	type MemoryToolDefinition,
} from "@memory-core/tools";
export {
	type FailedCommand,
	WORK_RECALL_DEADLINE_MS,
	workRecall,
} from "@memory-core/work-recall";
