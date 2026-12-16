/**
 * Command-line options of `bun run memory:measure`. The default target is the local Worker on
 * loopback. A live target is a bare HTTPS origin and needs `--confirm-live`, so no run reaches
 * a deployed service by accident. No test passes a live target to the harness.
 * @packageDocumentation
 */

/** Where the harness runs the fixture turns. */
export type MeasureTarget =
	| { kind: "local" }
	| {
			kind: "live";
			/** Bare HTTPS origin of the live service. */
			origin: string;
	  };

/**
 * Network of a local run. `loopback` runs the full measurement. `delayed` runs only the first
 * prompts of new sessions, on a synthetic delay profile.
 */
export type MeasureNetwork = "loopback" | "delayed";

/**
 * Index of a local run. `none` serves no vector and runs the full measurement. `late` measures
 * only the time from a capture to its first semantic match, with an index that serves late.
 */
export type MeasureIndex = "none" | "late";

/** Parsed options. */
export interface MeasureOptions {
	/** Target of the run. */
	target: MeasureTarget;
	/** Network of a local run. Always `loopback` for a live target. */
	network: MeasureNetwork;
	/** Index of a local run. Always `none` for a live target. */
	index: MeasureIndex;
	/** Folder of the JSON report, or `undefined` for a new temporary folder. */
	out?: string;
}

/** Options that take a value. */
const VALUE_OPTIONS = new Set(["--target", "--out", "--network", "--index"]);

/** Flags without a value. */
const FLAG_OPTIONS = new Set(["--confirm-live"]);

/**
 * Parse a live target. It must be a bare HTTPS origin: no user information, path, query or
 * fragment. Returns the normalized origin, or throws naming the rule.
 */
function liveOrigin(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error("--target must be local or a bare https origin.");
	}
	if (
		url.protocol !== "https:" ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		(url.pathname !== "/" && url.pathname !== "") ||
		value.includes("?") ||
		value.includes("#")
	)
		throw new Error("--target must be local or a bare https origin.");
	return url.origin;
}

/**
 * Parse `argv` (the arguments after the script). `--target local` is the default. A live
 * target throws unless `--confirm-live` is also given. An unknown option or a missing value
 * throws.
 */
export function parseMeasureOptions(argv: readonly string[]): MeasureOptions {
	const values = new Map<string, string>();
	const flags = new Set<string>();
	for (let index = 0; index < argv.length; index += 1) {
		const name = argv[index] ?? "";
		if (FLAG_OPTIONS.has(name)) {
			flags.add(name);
			continue;
		}
		if (!VALUE_OPTIONS.has(name)) throw new Error(`Unknown option ${name}.`);
		const value = argv[index + 1];
		if (value === undefined || value.startsWith("--"))
			throw new Error(`${name} needs a value.`);
		values.set(name, value);
		index += 1;
	}
	const raw = values.get("--target") ?? "local";
	const out = values.get("--out");
	const network = values.get("--network") ?? "loopback";
	if (network !== "loopback" && network !== "delayed")
		throw new Error("--network must be loopback or delayed.");
	const index = values.get("--index") ?? "none";
	if (index !== "none" && index !== "late")
		throw new Error("--index must be none or late.");
	if (index === "late" && network === "delayed")
		throw new Error("--index late needs the loopback network.");
	if (raw === "local")
		return { target: { kind: "local" }, network, index, out };
	if (network === "delayed")
		throw new Error("--network delayed needs the local target.");
	if (index === "late") throw new Error("--index late needs the local target.");
	const origin = liveOrigin(raw);
	if (!flags.has("--confirm-live"))
		throw new Error(
			"A live --target needs --confirm-live. The run enrolls real hosts against that service.",
		);
	return { target: { kind: "live", origin }, network, index, out };
}
