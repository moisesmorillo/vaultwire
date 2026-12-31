/**
 * Routes of the console. Each screen has a real URL under `/owner`, and the URLs of the retired
 * server-rendered pages open the screen that replaced them.
 * @packageDocumentation
 */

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
			/** Feed sequence of the change whose detail is open. */
			readonly seq?: number;
	  }
	| {
			readonly screen: "clients";
			/** Client whose inspector is open. */
			readonly clientId?: string;
			/** Cursor of the client list page. */
			readonly cursor?: string;
			/** Cursor of the grant page of the open client. */
			readonly grantsCursor?: string;
	  }
	| { readonly screen: "backups" }
	| { readonly screen: "storage" }
	| { readonly screen: "measurements" }
	| { readonly screen: "memory" }
	| {
			readonly screen: "records";
			/** A project id or `general`. Absent when the URL names none. */
			readonly scope?: string;
	  }
	| {
			readonly screen: "import";
			/** Project id of the staged items. Absent when the URL names none. */
			readonly project?: string;
	  }
	| { readonly screen: "appearance" }
	| { readonly screen: "missing" };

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

/** Fixed paths below the root and their screens. */
const FIXED: Readonly<Record<string, Route>> = {
	"": { screen: "overview" },
	"/": { screen: "overview" },
	"/exports": { screen: "backups" },
	"/blob-gc": { screen: "storage" },
	"/measurements": { screen: "measurements" },
	"/memory": { screen: "memory" },
	"/appearance": { screen: "appearance" },
};

/** Read a positive whole number of decimal digits. `undefined` for each other text. */
function positive(text: string | undefined): number | undefined {
	if (text === undefined || !/^[1-9]\d{0,15}$/.test(text)) return undefined;
	const value = Number(text);
	return Number.isSafeInteger(value) ? value : undefined;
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
 * the API, which checks them.
 */
export function parseRoute(pathname: string, search: string): Route {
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
			before: positive(value("before")),
			seq: positive(value("seq")),
		});
	if (rest === "/clients")
		return compact({ screen: "clients", cursor: value("cursor") });
	if (rest === "/memory/records")
		return compact({ screen: "records", scope: value("scope") });
	if (rest === "/memory/import")
		return compact({ screen: "import", project: value("project") });
	const grants = /^\/clients\/([^/]+)\/grants$/.exec(rest);
	if (grants?.[1]) {
		try {
			return compact({
				screen: "clients",
				clientId: decodeURIComponent(grants[1]),
				cursor: value("list"),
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
				seq: route.seq?.toString(),
			});
		case "clients":
			return route.clientId === undefined
				? withQuery(`${CONSOLE_ROOT}/clients`, { cursor: route.cursor })
				: withQuery(
						`${CONSOLE_ROOT}/clients/${encodeURIComponent(route.clientId)}/grants`,
						{ cursor: route.grantsCursor, list: route.cursor },
					);
		case "backups":
			return `${CONSOLE_ROOT}/exports`;
		case "storage":
			return `${CONSOLE_ROOT}/blob-gc`;
		case "measurements":
			return `${CONSOLE_ROOT}/measurements`;
		case "memory":
			return `${CONSOLE_ROOT}/memory`;
		case "records":
			return withQuery(`${CONSOLE_ROOT}/memory/records`, {
				scope: route.scope,
			});
		case "import":
			return withQuery(`${CONSOLE_ROOT}/memory/import`, {
				project: route.project,
			});
		case "appearance":
			return `${CONSOLE_ROOT}/appearance`;
	}
}
