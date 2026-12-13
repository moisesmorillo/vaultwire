import {
	type EditChange,
	type EditChangeRegion,
	type EditChanges,
	MAX_EDIT_CHANGE_REGION_CODE_POINTS,
	MAX_EDIT_CHANGE_REGIONS,
	MAX_EDIT_CHANGE_REGIONS_PER_EDIT,
	MAX_EDIT_CHANGES_BYTES,
} from "@vaultwire/protocol";

/** Most code points of context on each side of a region. The region text gets the rest. */
const CONTEXT_CODE_POINTS = 64;

/** UTF-8 bytes that `,"truncated":true` adds to one serialized entry. */
const TRUNCATED_FLAG_BYTES = new TextEncoder().encode(
	',"truncated":true',
).byteLength;

/** One kept region in the coordinates of the evolving text. */
interface TrackedRegion {
	/** Zero-based index of the edit that made the region. */
	entry: number;
	/** UTF-16 offset in the current evolving text. */
	offset: number;
	/** UTF-16 length of the region text; zero for a deletion point. */
	length: number;
}

/** Counters and flags of one edit while the operation runs. */
interface TrackedEntry {
	/** Every match of the edit, also the ones without a kept region. */
	matchCount: number;
	/** Kept regions of the edit that are still live. */
	regionCount: number;
	/** True when the edit lost a region to the per-edit or per-operation limit. */
	truncated: boolean;
	/** True when a later edit matched over one of its kept regions. */
	superseded: boolean;
}

/**
 * Bounded tracker of the regions that ordered replacements change, in final-note coordinates.
 * Each edit reports its matches in increasing pre-edit offsets between `startEdit` and
 * `finishEdit`. The tracker keeps at most 16 live regions for each edit and 64 for the whole
 * operation, but counts every match. Adjacent deletions of one edit meet at one final point
 * and share one zero-length region. A later match that overlaps a kept region, or covers or
 * touches a kept deletion point, marks that region's edit `superseded` and drops its regions.
 * Work for each match is constant amortized plus the regions it passes or overlaps, so a
 * one-million-match edit holds no more memory than a sixteen-match edit.
 */
export class EditEvidenceTracker {
	/** One entry for each started edit, in edit order. */
	private readonly entries: TrackedEntry[] = [];
	/** Kept regions of earlier edits, sorted by offset, in pre-edit coordinates. */
	private prior: TrackedRegion[] = [];
	/** Regions of the current edit and passed earlier regions, in post-edit coordinates. */
	private next: TrackedRegion[] = [];
	/** Position of the first earlier region that the current edit has not passed. */
	private cursor = 0;
	/** Cumulative length change of the current edit's matches so far, in UTF-16 units. */
	private delta = 0;
	/** UTF-16 length of the current edit's matched text. */
	private oldLength = 0;
	/** UTF-16 length of the current edit's replacement text. */
	private newLength = 0;
	/** Live kept regions of entries that are not superseded. */
	private live = 0;
	/** Highest live region count so far. A test seam for the tracking bound. */
	private peak = 0;

	/** Highest number of live kept regions at any time. Tests read it to prove the memory bound. */
	get peakTrackedRegions(): number {
		return this.peak;
	}

	/** Begin the next edit, which replaces text of `oldLength` units with text of `newLength` units. */
	startEdit(oldLength: number, newLength: number): void {
		this.entries.push({
			matchCount: 0,
			regionCount: 0,
			truncated: false,
			superseded: false,
		});
		this.next = [];
		this.cursor = 0;
		this.delta = 0;
		this.oldLength = oldLength;
		this.newLength = newLength;
	}

	/**
	 * Record one match of the current edit at `offset` in the text before this edit.
	 * Offsets must arrive in increasing order with non-overlapping matches.
	 */
	recordMatch(offset: number): void {
		const end = offset + this.oldLength;
		for (; this.cursor < this.prior.length; this.cursor += 1) {
			const region = this.prior[this.cursor] as TrackedRegion;
			const passed =
				region.length === 0
					? region.offset < offset
					: region.offset + region.length <= offset;
			if (!passed) break;
			this.carry(region, this.delta);
		}
		for (; this.cursor < this.prior.length; this.cursor += 1) {
			const region = this.prior[this.cursor] as TrackedRegion;
			const overlapped =
				region.length === 0 ? region.offset <= end : region.offset < end;
			if (!overlapped) break;
			this.supersede(region.entry);
		}
		const index = this.entries.length - 1;
		const current = this.entries[index] as TrackedEntry;
		current.matchCount += 1;
		const previous = this.next[this.next.length - 1];
		const repeatedPoint =
			this.newLength === 0 &&
			previous !== undefined &&
			previous.entry === index &&
			previous.length === 0 &&
			previous.offset === offset + this.delta;
		if (repeatedPoint) {
			// Adjacent deletions meet at one final point, so one region shows them all.
		} else if (
			current.regionCount < MAX_EDIT_CHANGE_REGIONS_PER_EDIT &&
			this.live < MAX_EDIT_CHANGE_REGIONS
		) {
			this.next.push({
				entry: index,
				offset: offset + this.delta,
				length: this.newLength,
			});
			current.regionCount += 1;
			this.live += 1;
			this.peak = Math.max(this.peak, this.live);
		} else current.truncated = true;
		this.delta += this.newLength - this.oldLength;
	}

	/** Close the current edit: shift the earlier regions after its last match and drop superseded ones. */
	finishEdit(): void {
		for (; this.cursor < this.prior.length; this.cursor += 1)
			this.carry(this.prior[this.cursor] as TrackedRegion, this.delta);
		this.prior = this.next.filter(
			(region) => !this.entries[region.entry]?.superseded,
		);
		this.next = [];
		this.cursor = 0;
	}

	/**
	 * Build the bounded evidence from the final text. Call it after the last `finishEdit`.
	 * `content` must be the exact text that the tracked edits produced.
	 */
	finalize(content: string): EditChanges {
		return finalizeChanges(content, this.entries, this.prior);
	}

	/** Move one live earlier region to the post-edit list, shifted by `shift` units. */
	private carry(region: TrackedRegion, shift: number): void {
		if (this.entries[region.entry]?.superseded) return;
		this.next.push({ ...region, offset: region.offset + shift });
	}

	/** Mark one earlier edit superseded once and release its live regions. */
	private supersede(entry: number): void {
		const tracked = this.entries[entry];
		if (tracked === undefined || tracked.superseded) return;
		tracked.superseded = true;
		this.live -= tracked.regionCount;
		tracked.regionCount = 0;
	}
}

/**
 * Evidence for a transform that changed one final range, such as `set_task` and
 * `append_under_heading`: one entry with `edit_index: 0`, `match_count: 1`, and one region.
 * `offset` and `length` are UTF-16 units in the final `content`.
 */
export function singleRegionChanges(
	content: string,
	offset: number,
	length: number,
): EditChanges {
	return finalizeChanges(
		content,
		[{ matchCount: 1, regionCount: 1, truncated: false, superseded: false }],
		[{ entry: 0, offset, length }],
	);
}

/**
 * Cut region text and context from the final text, then keep regions in order under the
 * serialized byte bound. Context is up to 64 code points on each side, and the region text gets
 * the rest of the 512 code-point budget; a cut text keeps the range and marks its entry
 * `truncated`. The byte budget first reserves the `truncated` flag of every entry that has a
 * region, so a dropped region never pushes the result past 16 KiB.
 */
function finalizeChanges(
	content: string,
	entries: readonly TrackedEntry[],
	regions: readonly TrackedRegion[],
): EditChanges {
	const changes: EditChange[] = entries.map((entry, index) => ({
		edit_index: index,
		match_count: entry.matchCount,
		regions: [],
		...(entry.truncated ? { truncated: true as const } : {}),
		...(entry.superseded ? { superseded: true as const } : {}),
	}));
	const encoder = new TextEncoder();
	const withRegion = new Set(regions.map((region) => region.entry));
	let used =
		encoder.encode(JSON.stringify(changes)).byteLength +
		changes.filter(
			(change, index) => withRegion.has(index) && change.truncated !== true,
		).length *
			TRUNCATED_FLAG_BYTES;
	let full = false;
	const ordered = [...regions].sort(
		(left, right) => left.entry - right.entry || left.offset - right.offset,
	);
	for (const tracked of ordered) {
		const change = changes[tracked.entry];
		if (change === undefined) continue;
		if (full) {
			change.truncated = true;
			continue;
		}
		const { region, cut } = excerpt(content, tracked.offset, tracked.length);
		const bytes =
			encoder.encode(JSON.stringify(region)).byteLength +
			(change.regions.length > 0 ? 1 : 0);
		if (used + bytes > MAX_EDIT_CHANGES_BYTES) {
			full = true;
			change.truncated = true;
			continue;
		}
		used += bytes;
		change.regions.push(region);
		if (cut) change.truncated = true;
	}
	return changes;
}

/**
 * Cut one region of the final text with its context. Returns the region and whether its text
 * lost a suffix to the code-point budget. All cuts fall on code-point boundaries.
 */
function excerpt(
	content: string,
	offset: number,
	length: number,
): { region: EditChangeRegion; cut: boolean } {
	const end = offset + length;
	const beforeStart = stepBack(content, offset, CONTEXT_CODE_POINTS);
	const afterEnd = stepForward(
		content,
		end,
		content.length,
		CONTEXT_CODE_POINTS,
	);
	const before = content.slice(beforeStart.index, offset);
	const after = content.slice(end, afterEnd.index);
	const budget =
		MAX_EDIT_CHANGE_REGION_CODE_POINTS - beforeStart.count - afterEnd.count;
	const textEnd = stepForward(content, offset, end, budget).index;
	return {
		region: {
			offset,
			length,
			text: content.slice(offset, textEnd),
			before,
			after,
		},
		cut: textEnd < end,
	};
}

/** True when the UTF-16 unit at `index` is a high surrogate followed by a low surrogate. */
function startsPair(text: string, index: number): boolean {
	const high = text.charCodeAt(index);
	const low = text.charCodeAt(index + 1);
	return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/** Move back from `index` by at most `limit` code points. Returns the new index and the count. */
function stepBack(
	text: string,
	index: number,
	limit: number,
): { index: number; count: number } {
	let at = index;
	let count = 0;
	while (count < limit && at > 0) {
		at -= at >= 2 && startsPair(text, at - 2) ? 2 : 1;
		count += 1;
	}
	return { index: at, count };
}

/**
 * Move forward from `index` by at most `limit` code points without passing `end`.
 * Returns the new index and the count.
 */
function stepForward(
	text: string,
	index: number,
	end: number,
	limit: number,
): { index: number; count: number } {
	let at = index;
	let count = 0;
	while (count < limit && at < end) {
		at += at + 1 < end && startsPair(text, at) ? 2 : 1;
		count += 1;
	}
	return { index: at, count };
}
