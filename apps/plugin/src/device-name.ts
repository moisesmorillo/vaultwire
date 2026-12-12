/** Largest device name length in UTF-16 code units, the same limit as the Worker client name. */
export const DEVICE_NAME_MAX_LENGTH = 80;

/** Fallback names from older plugin versions. A record with one of them is computed again. */
const LEGACY_DEFAULT_NAMES: ReadonlySet<string> = new Set([
	"Obsidian mobile",
	"Obsidian desktop",
]);

/** iOS names that iOS 16 and later return without a special entitlement. Compared case-insensitively. */
const GENERIC_IOS_NAMES: ReadonlySet<string> = new Set([
	"iphone",
	"ipad",
	"ipod touch",
]);

/**
 * Marketing names for recent Apple model identifiers.
 * The table is small on purpose. An unknown identifier gives "FAMILY (IDENTIFIER)", for example "iPad (iPad99,1)".
 */
const APPLE_MODEL_NAMES: Readonly<Record<string, string>> = {
	"iPad14,8": "iPad Air 11-inch (M2)",
	"iPad14,9": "iPad Air 11-inch (M2)",
	"iPad14,10": "iPad Air 13-inch (M2)",
	"iPad14,11": "iPad Air 13-inch (M2)",
	"iPad15,3": "iPad Air 11-inch (M3)",
	"iPad15,4": "iPad Air 11-inch (M3)",
	"iPad15,5": "iPad Air 13-inch (M3)",
	"iPad15,6": "iPad Air 13-inch (M3)",
	"iPad15,7": "iPad (A16)",
	"iPad15,8": "iPad (A16)",
	"iPad16,1": "iPad mini (A17 Pro)",
	"iPad16,2": "iPad mini (A17 Pro)",
	"iPad16,3": "iPad Pro 11-inch (M4)",
	"iPad16,4": "iPad Pro 11-inch (M4)",
	"iPad16,5": "iPad Pro 13-inch (M4)",
	"iPad16,6": "iPad Pro 13-inch (M4)",
	"iPhone15,4": "iPhone 15",
	"iPhone15,5": "iPhone 15 Plus",
	"iPhone16,1": "iPhone 15 Pro",
	"iPhone16,2": "iPhone 15 Pro Max",
	"iPhone17,1": "iPhone 16 Pro",
	"iPhone17,2": "iPhone 16 Pro Max",
	"iPhone17,3": "iPhone 16",
	"iPhone17,4": "iPhone 16 Plus",
	"iPhone17,5": "iPhone 16e",
};

/** Device family of the Obsidian host, from the Obsidian Platform flags. */
export type DevicePlatform =
	| "iphone"
	| "ipad"
	| "android"
	| "mac"
	| "windows"
	| "linux"
	| "unknown";

/** Visible label for each platform in the last-resort name. */
const PLATFORM_LABELS: Readonly<Record<DevicePlatform, string>> = {
	iphone: "iPhone",
	ipad: "iPad",
	android: "Android",
	mac: "Mac",
	windows: "Windows",
	linux: "Linux",
	unknown: "Obsidian",
};

/**
 * Where the stored name came from.
 * `edited` is a name the user typed. `computed` is a name that the resolution chain made.
 */
export type DeviceNameSource = "edited" | "computed";

/** Device-local name record. It never enters a file that syncs between devices. */
export interface DeviceNameRecord {
	/** Sanitized name, used as the OAuth client name and in conflict copy file names. */
	name: string;
	source: DeviceNameSource;
}

/**
 * Host sources for the resolution chain.
 * Each source can throw, reject, or return an unexpected value. The chain then uses the next step.
 */
export interface DeviceNameProbes {
	platform: DevicePlatform;
	/** Returns the Obsidian Sync device name. It is empty unless the user typed one. */
	syncDeviceName(): unknown;
	/** Returns the desktop host name. The chain calls it only on desktop platforms. */
	hostname(): unknown;
	/** Returns Capacitor `Device.getInfo()` data. The chain calls it only on mobile platforms. */
	deviceInfo(): Promise<unknown>;
	/** Returns a short random suffix for the last-resort name. */
	randomSuffix(): string;
}

/** Result of one resolution. `created` is true when the caller must save the new record. */
export interface ResolvedDeviceName {
	record: DeviceNameRecord;
	created: boolean;
}

/** Matches C0 and C1 control characters. They become a space. */
const CONTROL_CHARACTERS = /\p{Cc}/gu;
/**
 * Matches format, private-use, and unassigned code points, as the Worker client name rule does.
 * They are removed, so a bidi override cannot change how a conflict copy name looks.
 */
const INVISIBLE_CHARACTERS = /[\p{Cf}\p{Co}\p{Cn}]/gu;
/** Matches characters that are not safe in a conflict copy file name or an Obsidian link. */
const PATH_UNSAFE_CHARACTERS = /[/\\:*?"<>|#^[\]]/g;

/**
 * Makes a value safe as a device name.
 * It removes format, private-use, and unassigned code points.
 * It turns control characters into spaces and replaces path-unsafe characters with "-".
 * It collapses white space and keeps at most 80 UTF-16 code units.
 * It never splits a surrogate pair.
 * Returns null for a non-string value or a value that becomes empty.
 */
export function sanitizeDeviceName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const cleaned = value
		.replace(INVISIBLE_CHARACTERS, "")
		.replace(CONTROL_CHARACTERS, " ")
		.replace(PATH_UNSAFE_CHARACTERS, "-")
		.replace(/\s+/gu, " ")
		.trim();
	let limited = "";
	for (const character of cleaned) {
		if (limited.length + character.length > DEVICE_NAME_MAX_LENGTH) break;
		limited += character;
	}
	const name = limited.trim();
	return name.length > 0 ? name : null;
}

/** Returns the marketing name of a known Apple model identifier, or null. */
export function marketingNameForModel(model: string): string | null {
	return Object.hasOwn(APPLE_MODEL_NAMES, model)
		? (APPLE_MODEL_NAMES[model] ?? null)
		: null;
}

/**
 * Returns the device name record for this device.
 * The order is: an edited record, then a stored record that is not an old default.
 * Then the Obsidian Sync name, then the host name on desktop or Capacitor data on mobile.
 * The last step is a platform label with a random suffix.
 */
export async function resolveDeviceName(
	stored: unknown,
	probes: DeviceNameProbes,
): Promise<ResolvedDeviceName> {
	const record = parseDeviceNameRecord(stored);
	if (
		record &&
		(record.source === "edited" || !LEGACY_DEFAULT_NAMES.has(record.name))
	)
		return { record, created: false };
	const name =
		sanitizeDeviceName(attempt(() => probes.syncDeviceName())) ??
		(await platformName(probes)) ??
		lastResortName(probes);
	return { record: { name, source: "computed" }, created: true };
}

/** Accepts only a record whose name is already sanitized and whose source is known. */
export function parseDeviceNameRecord(value: unknown): DeviceNameRecord | null {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return null;
	const { name, source } = value as Record<string, unknown>;
	if (source !== "edited" && source !== "computed") return null;
	if (typeof name !== "string" || sanitizeDeviceName(name) !== name)
		return null;
	return { name, source };
}

/** Runs one synchronous host source and turns an exception into an absent value. */
function attempt(source: () => unknown): unknown {
	try {
		return source();
	} catch {
		return null;
	}
}

/** Uses the platform-specific source: the host name on desktop, Capacitor on mobile. */
async function platformName(probes: DeviceNameProbes): Promise<string | null> {
	switch (probes.platform) {
		case "mac":
		case "windows":
		case "linux":
			return desktopName(attempt(() => probes.hostname()));
		case "android":
			return androidName(await deviceInfo(probes));
		case "iphone":
		case "ipad":
			return appleName(await deviceInfo(probes));
		case "unknown":
			return null;
	}
}

/** Reads Capacitor device data and turns a rejection or a non-object into null. */
async function deviceInfo(
	probes: DeviceNameProbes,
): Promise<Record<string, unknown> | null> {
	try {
		const info = await probes.deviceInfo();
		return typeof info === "object" && info !== null
			? (info as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/** Removes only a trailing ".local" from a host name and keeps its case. */
function desktopName(hostname: unknown): string | null {
	if (typeof hostname !== "string") return null;
	return sanitizeDeviceName(hostname.trim().replace(/\.local$/i, ""));
}

/** Uses the Android device name, then manufacturer and model without a repeated brand. */
function androidName(info: Record<string, unknown> | null): string | null {
	if (!info) return null;
	const named = sanitizeDeviceName(info.name);
	if (named) return named;
	const manufacturer = sanitizeDeviceName(info.manufacturer);
	const model = sanitizeDeviceName(info.model);
	if (!model) return manufacturer;
	if (
		!manufacturer ||
		model.toLowerCase().startsWith(manufacturer.toLowerCase())
	)
		return model;
	return sanitizeDeviceName(`${manufacturer} ${model}`);
}

/** Uses a specific iOS name, else the marketing name or "FAMILY (IDENTIFIER)", for example "iPad (iPad99,1)". */
function appleName(info: Record<string, unknown> | null): string | null {
	if (!info) return null;
	const named = sanitizeDeviceName(info.name);
	if (named && !GENERIC_IOS_NAMES.has(named.toLowerCase())) return named;
	const model = sanitizeDeviceName(info.model);
	if (!model) return null;
	const marketing = marketingNameForModel(model);
	if (marketing) return marketing;
	const family = /^(iPhone|iPad|iPod)\d/.exec(model)?.[1];
	if (!family) return null;
	return sanitizeDeviceName(
		`${family === "iPod" ? "iPod touch" : family} (${model})`,
	);
}

/** Builds "LABEL · SUFFIX", for example "iPad · a1b2". A failing suffix source gives the label only. */
function lastResortName(probes: DeviceNameProbes): string {
	const label = PLATFORM_LABELS[probes.platform];
	const suffix = sanitizeDeviceName(attempt(() => probes.randomSuffix()));
	return sanitizeDeviceName(suffix ? `${label} · ${suffix}` : label) ?? label;
}
