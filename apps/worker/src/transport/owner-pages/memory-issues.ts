/**
 * Plain English sentences for open memory issues and the semantic budget use. Every result is
 * unescaped text.
 * @packageDocumentation
 */
import type {
	MemoryOwnerIssue,
	MemoryOwnerIssues,
	MemoryOwnerState,
} from "@vaultwire/protocol";

/**
 * Sentence of one capacity limit, after the project name. `replace` limits stop replacements,
 * the other limits stop every capture. An unknown limit gets {@link capacitySentence}'s general
 * sentence.
 */
const CAPACITY_SENTENCES: Readonly<
	Record<string, { stops: "Capture" | "Replacements"; reason: string }>
> = {
	database: { stops: "Capture", reason: "the vault database is full." },
	vault_files: { stops: "Capture", reason: "the vault is at its file limit." },
	pilot_files: {
		stops: "Capture",
		reason: "the memory folder is at its file limit.",
	},
	active_entries: {
		stops: "Capture",
		reason: "the project is at its active entry limit.",
	},
	archive: { stops: "Replacements", reason: "the project archive is full." },
	conflicts: {
		stops: "Replacements",
		reason:
			"the project has too many open conflicts. Resolve a conflict first. It clears after the next replacement passes.",
	},
	reconcile: {
		stops: "Capture",
		reason: "the database has no room for a repair pass.",
	},
};

/**
 * Plain sentence of one capacity issue. The subject is `<project_id>:<limit>`. The project
 * shows as its display path when the owner state lists it, else as its ID.
 */
function capacitySentence(
	issue: MemoryOwnerIssue,
	state: MemoryOwnerState,
): string {
	const split = issue.subject.indexOf(":");
	const projectId =
		split < 0 ? (issue.scope ?? "") : issue.subject.slice(0, split);
	const limit = split < 0 ? issue.subject : issue.subject.slice(split + 1);
	const project =
		state.projects.find((entry) => entry.project_id === projectId)
			?.display_path ?? projectId;
	const known = Object.hasOwn(CAPACITY_SENTENCES, limit)
		? CAPACITY_SENTENCES[limit]
		: undefined;
	return known
		? `${known.stops} stopped for ${project}: ${known.reason}`
		: `Capture stopped for ${project} at the limit ${limit}.`;
}

/** Plain sentence of one open memory issue, with its subject as plain text. The caller escapes it. */
export function issueSentence(
	issue: MemoryOwnerIssue,
	state: MemoryOwnerState,
): string {
	const subject = issue.subject;
	switch (issue.kind) {
		case "capacity":
			return capacitySentence(issue, state);
		case "oversized":
			return `A memory note is too large to read: ${subject}.`;
		case "invalid":
			return `A memory note does not parse: ${subject}.`;
		case "mismatch":
			return `A memory note has authority fields that differ from the ledger, so recall skips it: ${subject}.`;
		case "misnamed":
			return `A memory note has a file name that does not match its memory ID: ${subject}.`;
		case "duplicate":
			return `A memory note repeats another current fact, so recall skips it: ${subject}.`;
		case "unbound":
			return `A file in a memory folder is not bound to a memory record: ${subject}.`;
		case "inactive":
			return `A file is at the path of a retired, superseded or withdrawn memory record: ${subject}.`;
		case "index_debt":
			return `A memory record waits for semantic indexing, so recall finds it by text only: ${subject}.`;
		case "projection_error":
			return `Memory could not process a change to ${subject}.`;
		case "configuration":
			return `The server is not configured for semantic memory (${subject}).`;
		case "issue_overflow":
			return "More issues are open than the server records. Fix the listed issues first.";
	}
}

/** Semantic use line: the counts, or a note that the server does not count use yet. */
export function budgetUseSentence(
	use: MemoryOwnerIssues["budget_use"],
): string {
	return use === null
		? "Semantic use: not counted yet."
		: `Semantic use: ${use.today_recalls} recalls today, ${use.month_recalls} this month, ${use.recovery_reserve} held in reserve.`;
}
