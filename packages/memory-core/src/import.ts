import {
	type ActiveBinding,
	activeBinding,
	sessionIdentity,
} from "@memory-core/binding";
import { accessToken } from "@memory-core/oauth";
import type { MemoryRuntime } from "@memory-core/runtime";
import { countImports, stageImport } from "@memory-core/service";
import type { SessionContext } from "@memory-core/session";
import { MemoryImportToolInputSchema } from "@memory-core/tools";
import {
	findMemoryTextHazard,
	MEMORY_CANDIDATE_SCHEMA_VERSION,
	MemoryImportItemSchema,
	type MemoryImportStageAnswer,
} from "@vaultwire/protocol";

/** Maximum wait in milliseconds for token access and the status read together. */
const COUNT_TIMEOUT_MS = 3000;

/** Only a verified count or a fixed reason may reach the status command. */
type ImportCount = number | "unbound" | "unsupported" | "unavailable";

/** Bound token access and the GET even when the local secret store ignores cancellation. */
export async function importCount(
	runtime: MemoryRuntime,
	active: ActiveBinding,
): Promise<ImportCount> {
	if (!active.ok) return "unbound";
	const { binding } = active;
	const signal = AbortSignal.timeout(COUNT_TIMEOUT_MS);
	const deadline = new Promise<"unavailable">((resolve) => {
		signal.addEventListener("abort", () => resolve("unavailable"), {
			once: true,
		});
	});
	/** Never send a late credential or expose a failed service reply. */
	async function readCount(): Promise<ImportCount> {
		const token = await accessToken(runtime, binding, signal);
		if (token === null || signal.aborted) return "unavailable";
		const reply = await countImports(runtime, {
			origin: binding.origin,
			token,
			signal,
			timeoutMs: COUNT_TIMEOUT_MS,
		});
		if (reply.ok) return reply.value.staged;
		return reply.status === 404 || reply.status === 405
			? "unsupported"
			: "unavailable";
	}
	try {
		return await Promise.race([readCount(), deadline]);
	} catch {
		return "unavailable";
	}
}

/** Shared deadline in milliseconds for grant access, handshake and staging. */
const IMPORT_TIMEOUT_MS = 5000;

/** Only the outcome and an optional wait in seconds may reach the model. */
type ImportResult =
	| { result: MemoryImportStageAnswer["result"] }
	| {
			refused:
				| "not_enrolled"
				| "invalid_candidate"
				| "unsupported"
				| "forbidden"
				| "epoch_changed"
				| "timeout"
				| "unavailable";
	  }
	| { refused: "capped"; retry_after?: number };

/** Send one safe fact under the session epoch. Never write a local proposal or retry a request. */
export async function importItem(
	runtime: MemoryRuntime,
	context: SessionContext,
	input: unknown,
): Promise<ImportResult> {
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return { refused: "not_enrolled" };
	const fields = MemoryImportToolInputSchema.safeParse(input);
	if (!fields.success) return { refused: "invalid_candidate" };
	const item = MemoryImportItemSchema.safeParse({
		...fields.data,
		schema_version: MEMORY_CANDIDATE_SCHEMA_VERSION,
	});
	if (
		!item.success ||
		findMemoryTextHazard(item.data.condition) !== null ||
		findMemoryTextHazard(item.data.learning) !== null
	)
		return { refused: "invalid_candidate" };
	const signal = AbortSignal.timeout(IMPORT_TIMEOUT_MS);
	const token = await accessToken(runtime, active.binding, signal);
	const identity = await sessionIdentity(
		runtime,
		context,
		active.binding,
		token,
		IMPORT_TIMEOUT_MS,
		signal,
	);
	if (signal.aborted) return { refused: "timeout" };
	if (token === null || identity === null) return { refused: "unavailable" };
	const reply = await stageImport(runtime, {
		origin: active.binding.origin,
		token,
		signal,
		timeoutMs: IMPORT_TIMEOUT_MS,
		request: {
			session: context.hostSessionId,
			epoch: identity.epoch,
			item: item.data,
		},
	});
	if (signal.aborted || ("failure" in reply && reply.failure === "timeout"))
		return { refused: "timeout" };
	if (reply.ok) return { result: reply.value.result };
	if (reply.status === 404) return { refused: "unsupported" };
	if (reply.status === 401 || reply.status === 403)
		return { refused: "forbidden" };
	if (reply.status === 429 && reply.error?.error === "capped") {
		const { retry_after } = reply.error;
		return retry_after === undefined
			? { refused: "capped" }
			: { refused: "capped", retry_after };
	}
	if (reply.status === 409 && reply.error?.error === "epoch_mismatch")
		return { refused: "epoch_changed" };
	if (reply.status === 422 && reply.error?.error === "invalid_candidate")
		return { refused: "invalid_candidate" };
	return { refused: "unavailable" };
}
