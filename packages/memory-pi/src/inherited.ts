/**
 * Local check against recall blocks that the session history holds. A forked session copies
 * the recall blocks of its parent, but its own session key starts with no recalled texts. The
 * core injected-fact check then cannot see those blocks, so the extension checks them here.
 * @packageDocumentation
 */
import type { PiContext, PiSessionEntry } from "@memory-pi/pi-api";
import {
	MEMORY_RECALL_TOOL,
	referenceFingerprints,
	textFingerprint,
} from "@vaultwire/memory-core";

/** Pi message type of the injected recall block. */
export const RECALL_MESSAGE_TYPE = "vaultwire-memory";

/** Text of one message content: a string, or the joined text blocks. */
export function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) =>
			typeof block === "object" &&
			block !== null &&
			(block as { type?: unknown }).type === "text" &&
			typeof (block as { text?: unknown }).text === "string"
				? (block as { text: string }).text
				: "",
		)
		.join("\n");
}

/**
 * Text of one entry that can hold recall blocks: an automatic recall message
 * (`custom_message` of {@link RECALL_MESSAGE_TYPE}), a `memory_recall` tool result, or a `bash`
 * result, which can hold the memory of a failed command. Any other entry gives `undefined`.
 */
function recallText(entry: PiSessionEntry): string | undefined {
	if (entry.type === "custom_message")
		return entry.customType === RECALL_MESSAGE_TYPE
			? contentText(entry.content)
			: undefined;
	if (
		entry.type === "message" &&
		entry.message?.role === "toolResult" &&
		(entry.message.toolName === MEMORY_RECALL_TOOL.name ||
			entry.message.toolName === "bash")
	)
		return contentText(entry.message.content);
	return undefined;
}

/**
 * Core fingerprints of every condition and learning in the recall blocks of the current
 * branch, the blocks copied from a parent session included.
 */
export function branchRecallFingerprints(ctx: PiContext): Set<string> {
	const fingerprints = new Set<string>();
	for (const entry of ctx.sessionManager.getBranch()) {
		const text = recallText(entry);
		if (text !== undefined)
			for (const fingerprint of referenceFingerprints(text))
				fingerprints.add(fingerprint);
	}
	return fingerprints;
}

/**
 * Whether candidate `input` has a `learning` equal, by core fingerprint, to a condition or
 * learning of a recall block in the current branch. Input without a string `learning` gives
 * `false`, and the core schema check then refuses it.
 */
export function copiesBranchRecall(ctx: PiContext, input: unknown): boolean {
	const learning = (input as { learning?: unknown } | null)?.learning;
	if (typeof learning !== "string") return false;
	return branchRecallFingerprints(ctx).has(textFingerprint(learning));
}
