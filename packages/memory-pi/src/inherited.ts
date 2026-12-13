/**
 * Local check against recall blocks that the session history holds. A forked session copies
 * the recall blocks of its parent, but its own session key starts with no recalled texts. The
 * core injected-fact check then cannot see those blocks, so the extension checks them here.
 * @packageDocumentation
 */
import type { PiContext } from "@memory-pi/pi-api";

/** Pi message type of the injected recall block. */
export const RECALL_MESSAGE_TYPE = "vaultwire-memory";

/**
 * One entry of a core reference block: its header line, then `condition:` and `learning:`. The
 * text of each field runs to the next entry header or to the closing tag.
 */
const BLOCK_ENTRY =
	/^\[\d+\] [^\n]*\ncondition: ([\s\S]*?)\nlearning: ([\s\S]*?)(?=\n\[\d+\] |\n<\/vaultwire-memory-reference>)/gm;

/**
 * Comparable form of one text, the same rule as the core fingerprint: NFC, collapsed white
 * space, trimmed and in lower case.
 */
function comparable(text: string): string {
	return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Text of one message entry content: a string, or the joined text blocks. */
function contentText(content: unknown): string {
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
 * Comparable conditions and learnings of every recall block in the current branch, the
 * blocks copied from a parent session included.
 */
export function branchRecalledTexts(ctx: PiContext): Set<string> {
	const texts = new Set<string>();
	for (const entry of ctx.sessionManager.getBranch()) {
		if (
			entry.type !== "custom_message" ||
			entry.customType !== RECALL_MESSAGE_TYPE
		)
			continue;
		for (const match of contentText(entry.content).matchAll(BLOCK_ENTRY))
			for (const text of [match[1], match[2]])
				if (text) texts.add(comparable(text));
	}
	return texts;
}

/**
 * Whether candidate `input` has a `learning` equal to a condition or learning of a recall
 * block in the current branch. Input without a string `learning` gives `false`, and the core
 * schema check then refuses it.
 */
export function copiesBranchRecall(ctx: PiContext, input: unknown): boolean {
	const learning = (input as { learning?: unknown } | null)?.learning;
	if (typeof learning !== "string") return false;
	return branchRecalledTexts(ctx).has(comparable(learning));
}
