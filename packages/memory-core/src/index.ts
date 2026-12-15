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
} from "@memory-core/flush";
export { referenceFingerprints } from "@memory-core/format";
export { main } from "@memory-core/main";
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
	RECALL_DEADLINE_MS,
	type RecallOutcome,
	type RecallTurn,
} from "@memory-core/recall";
export {
	hasStrandedEntries,
	RETRY_BUDGET_MS,
	type RetryRequest,
	runRetryProcess,
	startRetryProcess,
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
export { stagedSessionKeys } from "@memory-core/staging";
export {
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
	MemoryRecallToolInputSchema,
	type MemoryToolDefinition,
} from "@memory-core/tools";
