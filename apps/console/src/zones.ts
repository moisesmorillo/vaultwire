/**
 * The time zones that the Profile offers and the search in them. Each function gets the instant
 * of the offsets, so none reads the clock.
 * @packageDocumentation
 */
import { zoneOffset } from "@console/format";

/** Name of the time zone UTC, which has its own entry above the regions. */
export const UTC = "UTC";

/** One time zone that the owner can select. */
export interface ZoneOption {
	/** IANA name, which is also the value that the service stores. */
	readonly name: string;
	/** Offset from UTC at the instant of the list, such as `UTC-5`. `null` when not shown. */
	readonly offset: string | null;
	/** Text of the closed control: the name and the offset, such as `America/Bogota (UTC-5)`. */
	readonly label: string;
	/** Text that a search compares: region, city and offset, such as `america bogota utc-5`. */
	readonly search: string;
	/** Start in `search` of the last part of the name, which is the city. */
	readonly city: number;
	/** Start in `search` of the text after the region. A search finds its text from here. */
	readonly tail: number;
}

/** The time zones of one region, such as America. */
export interface ZoneGroup {
	/** First part of the IANA names of the group. It is a proper name and has no translation. */
	readonly region: string;
	readonly zones: readonly ZoneOption[];
}

/**
 * Give the text that a search compares, for a time zone name or for the text of the owner: lower
 * case, no accents, and one space for each run of spaces, underscores, slashes and parentheses.
 */
export function searchText(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[_/\s()]+/g, " ")
		.trim();
}

/**
 * Make the option of one time zone name. `at` is the instant of the offset, in milliseconds.
 * UTC, and a name that this browser does not know, have no offset.
 */
export function zoneOption(name: string, at: number): ZoneOption {
	const offset = name === UTC ? null : zoneOffset(name, at);
	const parts = name.split("/");
	const last = searchText(parts.at(-1) ?? "");
	const whole = searchText(name);
	return {
		name,
		offset,
		label: offset ? `${name} (${offset})` : name,
		search: offset ? `${whole} ${offset.toLowerCase()}` : whole,
		city: whole.length - last.length,
		tail: parts.length > 1 ? searchText(parts[0] ?? "").length + 1 : 0,
	};
}

/** Give the time zone names that this browser knows. A browser without the list gives none. */
function knownZones(): readonly string[] {
	try {
		return Intl.supportedValuesOf("timeZone");
	} catch {
		return [];
	}
}

/**
 * List the time zones of `names` by region and by name, with their offset at `at`. The default
 * names are those that this browser knows. Names without a region, and the `Etc` names, are not
 * in the groups.
 */
export function zoneGroups(
	at: number,
	names: readonly string[] = knownZones(),
): readonly ZoneGroup[] {
	const groups = new Map<string, ZoneOption[]>();
	for (const name of names) {
		const region = name.split("/")[0] ?? "";
		if (!name.includes("/") || region === "Etc") continue;
		const zones = groups.get(region) ?? [];
		zones.push(zoneOption(name, at));
		groups.set(region, zones);
	}
	return [...groups.entries()]
		.sort(([one], [other]) => one.localeCompare(other))
		.map(([region, zones]) => ({ region, zones }));
}

/**
 * Give the rank of a time zone for a search text from {@link searchText}: 0 when the city starts
 * with the text, 1 for another match, and -1 for no match. A match is the text at the start of
 * the name, such as `europe` or `america bog`, or at any place after the region, such as `york`
 * or `utc-5`. The text inside a region name is no match: `ma` must not find each name of America.
 */
function zoneRank(zone: ZoneOption, needle: string): number {
	if (zone.search.startsWith(needle, zone.city)) return 0;
	return zone.search.startsWith(needle) ||
		zone.search.indexOf(needle, zone.tail) >= 0
		? 1
		: -1;
}

/**
 * Find the time zones that match the text of the owner. Each group keeps its matches only, with
 * a city that starts with the text first. A group with such a city comes before the other
 * groups. In each other respect the order of `groups` stays. An empty text gives `groups`.
 */
export function findZones(
	groups: readonly ZoneGroup[],
	query: string,
): readonly ZoneGroup[] {
	const needle = searchText(query);
	if (!needle) return groups;
	const found: { group: ZoneGroup; best: number }[] = [];
	for (const group of groups) {
		const ranked = group.zones
			.map((zone) => ({ zone, rank: zoneRank(zone, needle) }))
			.filter((entry) => entry.rank >= 0)
			// The sort is stable, so the names of one rank keep their order.
			.sort((one, other) => one.rank - other.rank);
		const first = ranked[0];
		if (first)
			found.push({
				group: { region: group.region, zones: ranked.map(({ zone }) => zone) },
				best: first.rank,
			});
	}
	return found
		.sort((one, other) => one.best - other.best)
		.map(({ group }) => group);
}

/** Most pixels of the height of the open list. */
const LIST_MOST = 340;

/** Least pixels of the height of the open list: three options of a phone. */
const LIST_LEAST = 132;

/** Pixels between the input and its list. */
const LIST_GAP = 4;

/** Least pixels between the control and an edge of the visible area. */
const LIST_EDGE = 8;

/**
 * Give the place of the open list below its input, in CSS pixels of the page view. `input` is
 * the box of the input. `view` is the visible area, which is smaller than the window while a
 * phone shows its keyboard. `content` is the height of the complete list.
 *
 * `height` is the most height of the list: the input and the list fit in the visible area.
 * `scroll` is how far the page must scroll down so that the list ends inside the visible area.
 * It is never more than the input can move up and stay visible, and never negative.
 */
export function listPlace(
	input: { top: number; bottom: number },
	view: { top: number; height: number },
	content: number,
): { height: number; scroll: number } {
	const height = Math.max(
		LIST_LEAST,
		Math.min(
			LIST_MOST,
			view.height - (input.bottom - input.top) - LIST_GAP - 2 * LIST_EDGE,
		),
	);
	const over =
		input.bottom +
		LIST_GAP +
		Math.min(content, height) +
		LIST_EDGE -
		(view.top + view.height);
	const room = input.top - view.top - LIST_EDGE;
	return { height, scroll: Math.max(0, Math.min(over, room)) };
}
