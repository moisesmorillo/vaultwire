/**
 * Routes of the console. Each screen has a real URL under `/owner`, and the URLs of the retired
 * server-rendered pages open the screen that replaced them.
 * @packageDocumentation
 */
import {
	HISTORY_RANGES,
	type HistoryRange,
	parseRange,
	RANGE_HOURS,
} from "@console/charts/scale";
import {
	MEASUREMENT_HISTORY_LIMITS,
	OWNER_DEFAULT_PAGE_SIZE,
	OWNER_PAGE_SIZES,
} from "@vaultwire/protocol";

/** Row count of one list page. The owner selects it, and the URL holds it. */
export type PageSize = (typeof OWNER_PAGE_SIZES)[number];

/** One place in the console, read from a URL. */
export type Route =
	| { readonly screen: "overview" }
	| {
			readonly screen: "activity";
			/** Client ID of the client filter. */
			readonly client?: string;
			/** Folder of the folder filter. */
			readonly folder?: string;
			/** Text that the path must contain. */
			readonly query?: string;
			/** Cursor of the range: the page starts below this feed sequence. */
			readonly before?: number;
			/** Cursor of the range toward the newest change: the page starts above this sequence. */
			readonly after?: number;
			/** Row count of a page. Absent for the default count. */
			readonly size?: PageSize;
			/** Feed sequence of the change whose detail is open. */
			readonly seq?: number;
	  }
	| {
			readonly screen: "clients";
			/** Client whose inspector is open. */
			readonly clientId?: string;
			/** Cursor of the client list page. */
			readonly cursor?: string;
			/** Row count of a client page. Absent for the default count. */
			readonly size?: PageSize;
			/** Cursor of the grant page of the open client. */
			readonly grantsCursor?: string;
	  }
	| {
			readonly screen: "backups";
			/** Cursor of the page of completed exports. */
			readonly cursor?: string;
			/** Row count of a page. Absent for the default count. */
			readonly size?: PageSize;
	  }
	| { readonly screen: "storage" }
	| {
			readonly screen: "measurements";
			/** Range of the charts. Absent for the default range, the first of the ranges. */
			readonly range?: HistoryRange;
			/** View of the history. Absent for the charts, which are the default view. */
			readonly view?: "table";
			/** True when the table shows only the hours with requests. Absent for each hour. */
			readonly requests?: true;
			/**
			 * Cursor of the table page: the page starts below this hour start, in Unix
			 * milliseconds. Only the table view has it.
			 */
			readonly before?: number;
			/**
			 * Cursors of the pages that the owner came through to this page, first page first, so
			 * "Previous" returns the exact page that the owner left. `0` is the first page, which
			 * has no cursor. Only a page with a cursor has it.
			 */
			readonly trail?: readonly number[];
			/** Row count of a table page. Absent for the default count. */
			readonly size?: PageSize;
			/** Start, in Unix milliseconds, of the hour whose detail is open. Only the table view has it. */
			readonly hour?: number;
	  }
	| {
			readonly screen: "memory";
			/** Section of the memory screen. Absent for the project list. */
			readonly tab?: MemoryTab;
	  }
	| {
			readonly screen: "records";
			/** A project id or `general`. Absent when the URL names none. */
			readonly scope?: string;
			/** Memory id of the record whose detail is open. */
			readonly record?: string;
	  }
	| {
			readonly screen: "import";
			/** Project id of the staged items. Absent when the URL names none. */
			readonly project?: string;
	  }
	| { readonly screen: "profile" }
	| { readonly screen: "missing" };

/** Sections of the memory screen that a URL names. The project list is the section of a URL without a name. */
export const MEMORY_TABS = ["import", "machines", "recall", "health"] as const;

/** One section of the memory screen that a URL names. */
export type MemoryTab = (typeof MEMORY_TABS)[number];

/** Name of a screen. */
export type Screen = Route["screen"];

/** Path prefix of every console page. It is not a page URL: see {@link OVERVIEW_PATH}. */
export const CONSOLE_ROOT = "/owner";

/**
 * URL of the Overview, with the final slash. Cloudflare Access covers `/owner/*` only, so the
 * bare `/owner` reaches the Worker without the owner session. The Worker answers it with a
 * redirect to this path. Each link uses this path, so a reload stays behind Access.
 */
export const OVERVIEW_PATH = `${CONSOLE_ROOT}/`;

/** Path below the root of the retired Appearance screen. The Profile replaced it. */
const RETIRED_APPEARANCE = "/appearance";

/** Fixed paths below the root and their screens. */
const FIXED: Readonly<Record<string, Route>> = {
	"": { screen: "overview" },
	"/": { screen: "overview" },
	"/blob-gc": { screen: "storage" },
	"/profile": { screen: "profile" },
	[RETIRED_APPEARANCE]: { screen: "profile" },
};

/**
 * Tell if a path is a retired page URL that opens a screen with another URL. The application
 * then replaces the URL with the one of the screen, so the retired URL does not stay in the
 * address bar or in the history.
 */
export function isRetiredPath(pathname: string): boolean {
	return pathname === `${CONSOLE_ROOT}${RETIRED_APPEARANCE}`;
}

/** Read a positive whole number of decimal digits. `undefined` for each other text. */
function positive(text: string | undefined): number | undefined {
	if (text === undefined || !/^[1-9]\d{0,15}$/.test(text)) return undefined;
	const value = Number(text);
	return Number.isSafeInteger(value) ? value : undefined;
}

/**
 * Read a page size. `undefined` for the default size and for each text that is not a size, so a
 * route has one form for the default.
 */
function pageSize(text: string | undefined): PageSize | undefined {
	const size = OWNER_PAGE_SIZES.find((item) => String(item) === text);
	return size === OWNER_DEFAULT_PAGE_SIZE ? undefined : size;
}

/** Most cursors of a table trail: the pages of the longest range with the smallest page. */
const TRAIL_LIMIT = Math.ceil(
	MEASUREMENT_HISTORY_LIMITS.retentionHours / Math.min(...OWNER_PAGE_SIZES),
);

/**
 * Read the page and the open hour of the measurement table. `range` is the range of the route
 * and `now` the current time in Unix milliseconds. The screen reads the hours from `from`
 * through the current hour, so a value outside them names no row. An hour is the start of a
 * whole hour in the range. A cursor is a whole hour above the oldest hour and below the end of
 * the range. A trail is `0` for the first page, then cursors in descending order, each above
 * the cursor of the page. Each other text gives no value, so no bad number reaches a date format.
 */
function tablePlace(
	text: {
		readonly before: string | undefined;
		readonly trail: string | undefined;
		readonly hour: string | undefined;
	},
	range: HistoryRange,
	now: number,
): { before?: number; trail?: number[]; hour?: number } {
	const { hourMs } = MEASUREMENT_HISTORY_LIMITS;
	const to = Math.floor(now / hourMs) * hourMs + hourMs;
	const from = to - RANGE_HOURS[range] * hourMs;
	/** Read a whole hour from `low` and below `to`. */
	const hourOf = (value: string | undefined, low: number) => {
		const time = positive(value);
		return time !== undefined && time % hourMs === 0 && time >= low && time < to
			? time
			: undefined;
	};
	const before = hourOf(text.before, from + hourMs);
	const parts = before === undefined ? [] : (text.trail?.split(".") ?? []);
	const trail = parts.map((part, index) =>
		index === 0 && part === "0" ? 0 : hourOf(part, from + hourMs),
	);
	// Each page is older than the page before it, so the cursors go down to the cursor now.
	const ordered =
		parts.length > 0 &&
		parts.length <= TRAIL_LIMIT &&
		trail.every(
			(cursor, index) =>
				cursor !== undefined &&
				(cursor === 0 || cursor > (before ?? 0)) &&
				(index === 0 || cursor < (trail[index - 1] || Number.MAX_VALUE)),
		);
	return {
		before,
		trail: ordered ? (trail as number[]) : undefined,
		hour: hourOf(text.hour, from),
	};
}

/** Give the row count of a page for a route: its size, or the default size. */
export function rowsOf(route: { readonly size?: PageSize }): PageSize {
	return route.size ?? OWNER_DEFAULT_PAGE_SIZE;
}

/** Keep only the fields that have a value, so equal routes compare as equal. */
function compact<T extends object>(route: T): T {
	return Object.fromEntries(
		Object.entries(route).filter(([, value]) => value !== undefined),
	) as T;
}

/**
 * Read a route from a path and a query string. The Overview has two forms, `/owner` and
 * `/owner/`: an old link or a history entry can hold the bare form. An unknown path, and a client id with a bad
 * percent escape, give the `missing` screen. The values are not trusted: the caller sends them to
 * the API, which checks them. The measurement table is the exception: the console pages its
 * hours itself, so this function checks each of its values, and a value that occurs two times
 * counts as absent. `now` is the current time in Unix milliseconds, for those checks.
 */
export function parseRoute(
	pathname: string,
	search: string,
	now: number = Date.now(),
): Route {
	if (!pathname.startsWith(CONSOLE_ROOT)) return { screen: "missing" };
	const rest = pathname.slice(CONSOLE_ROOT.length);
	const query = new URLSearchParams(search);
	/** Give one query value. An empty value counts as absent. */
	const value = (name: string) => query.get(name) || undefined;
	const fixed = FIXED[rest];
	if (fixed) return fixed;
	if (rest === "/activity")
		return compact({
			screen: "activity",
			client: value("client"),
			folder: value("folder"),
			query: value("q"),
			// One range has one direction. A URL with both keeps the older direction.
			before: positive(value("before")),
			after:
				positive(value("before")) === undefined
					? positive(value("after"))
					: undefined,
			size: pageSize(value("size")),
			seq: positive(value("seq")),
		});
	if (rest === "/measurements") {
		/** Give one query value that occurs one time. Two values of one name count as absent. */
		const one = (name: string) =>
			query.getAll(name).length === 1 ? value(name) : undefined;
		const range = parseRange(one("range"));
		const table = one("view") === "table";
		const place = table
			? tablePlace(
					{ before: one("before"), trail: one("trail"), hour: one("hour") },
					range,
					now,
				)
			: {};
		return compact({
			screen: "measurements",
			range: range === HISTORY_RANGES[0] ? undefined : range,
			view: table ? "table" : undefined,
			requests: one("requests") === "1" ? true : undefined,
			before: place.before,
			trail: place.trail,
			size: pageSize(one("size")),
			hour: place.hour,
		});
	}
	if (rest === "/clients")
		return compact({
			screen: "clients",
			cursor: value("cursor"),
			size: pageSize(value("size")),
		});
	if (rest === "/exports")
		return compact({
			screen: "backups",
			cursor: value("cursor"),
			size: pageSize(value("size")),
		});
	if (rest === "/memory")
		return compact({
			screen: "memory",
			tab: MEMORY_TABS.find((tab) => tab === value("tab")),
		});
	if (rest === "/memory/records")
		return compact({
			screen: "records",
			scope: value("scope"),
			record: value("record"),
		});
	if (rest === "/memory/import")
		return compact({ screen: "import", project: value("project") });
	const grants = /^\/clients\/([^/]+)\/grants$/.exec(rest);
	if (grants?.[1]) {
		try {
			return compact({
				screen: "clients",
				clientId: decodeURIComponent(grants[1]),
				cursor: value("list"),
				size: pageSize(value("size")),
				grantsCursor: value("cursor"),
			});
		} catch {
			return { screen: "missing" };
		}
	}
	return { screen: "missing" };
}

/** Add the query values that are present to a path. */
function withQuery(
	path: string,
	values: Readonly<Record<string, string | undefined>>,
): string {
	const query = new URLSearchParams();
	for (const [name, value] of Object.entries(values))
		if (value !== undefined) query.set(name, value);
	const text = query.toString();
	return text ? `${path}?${text}` : path;
}

/**
 * Give the URL of a route. `parseRoute` reads it back as the same route, except `missing`, which
 * gives the URL of the Overview. No route gives the bare `/owner`: see {@link OVERVIEW_PATH}.
 */
export function routeHref(route: Route): string {
	switch (route.screen) {
		case "overview":
		case "missing":
			return OVERVIEW_PATH;
		case "activity":
			return withQuery(`${CONSOLE_ROOT}/activity`, {
				client: route.client,
				folder: route.folder,
				q: route.query,
				before: route.before?.toString(),
				after: route.before === undefined ? route.after?.toString() : undefined,
				size: route.size?.toString(),
				seq: route.seq?.toString(),
			});
		case "clients":
			return route.clientId === undefined
				? withQuery(`${CONSOLE_ROOT}/clients`, {
						cursor: route.cursor,
						size: route.size?.toString(),
					})
				: withQuery(
						`${CONSOLE_ROOT}/clients/${encodeURIComponent(route.clientId)}/grants`,
						{
							cursor: route.grantsCursor,
							list: route.cursor,
							size: route.size?.toString(),
						},
					);
		case "backups":
			return withQuery(`${CONSOLE_ROOT}/exports`, {
				cursor: route.cursor,
				size: route.size?.toString(),
			});
		case "storage":
			return `${CONSOLE_ROOT}/blob-gc`;
		case "measurements":
			return withQuery(`${CONSOLE_ROOT}/measurements`, {
				range: route.range === HISTORY_RANGES[0] ? undefined : route.range,
				view: route.view,
				requests: route.requests ? "1" : undefined,
				before: route.view ? route.before?.toString() : undefined,
				trail:
					route.view && route.before !== undefined && route.trail?.length
						? route.trail.join(".")
						: undefined,
				size: route.size?.toString(),
				hour: route.view ? route.hour?.toString() : undefined,
			});
		case "memory":
			return withQuery(`${CONSOLE_ROOT}/memory`, { tab: route.tab });
		case "records":
			return withQuery(`${CONSOLE_ROOT}/memory/records`, {
				scope: route.scope,
				record: route.record,
			});
		case "import":
			return withQuery(`${CONSOLE_ROOT}/memory/import`, {
				project: route.project,
			});
		case "profile":
			return `${CONSOLE_ROOT}/profile`;
	}
}
