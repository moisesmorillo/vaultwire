import type { EditChange, EditChanges } from "@vaultwire/protocol";

/**
 * Describe partial-edit evidence for clients that show only the text block of a tool result.
 * Each edit gets one line with its `match_count` and the `offset` and `length` of each returned
 * region, in UTF-16 units of the final note. The summary never holds note text. The evidence
 * limits of 50 edits and 64 regions also bound its size.
 */
export function editSummary(changes: EditChanges): string {
	return [
		"changes, as ranges in the final note (region text is in structuredContent):",
		...changes.map((change) => {
			const count = change.regions.length;
			const ranges = change.regions
				.map(({ offset, length }) => `offset ${offset} length ${length}`)
				.join(", ");
			return `edit ${change.edit_index}: match_count ${change.match_count}, ${count} region${count === 1 ? "" : "s"}${ranges === "" ? "" : `: ${ranges}`}${evidenceNote(change)}`;
		}),
	].join("\n");
}

/**
 * Say what the evidence of one edit lacks, or return an empty string when it is complete.
 * `truncated` alone has two meanings: with a region for each match only the region text is cut,
 * and with fewer regions a change is not shown, so the agent must read the note.
 */
function evidenceNote(change: EditChange): string {
	if (change.superseded)
		return " (superseded by a later edit, read the note to verify)";
	if (!change.truncated) return "";
	return change.regions.length < change.match_count
		? " (some regions are not listed, read the note to verify)"
		: " (only the region text is cut, no new read needed)";
}
