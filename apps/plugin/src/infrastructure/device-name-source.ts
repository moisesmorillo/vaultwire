import {
	type DeviceNameProbes,
	type DeviceNameRecord,
	type DevicePlatform,
	parseDeviceNameRecord,
	resolveDeviceName,
} from "@plugin/device-name";

/** Device-local storage key. Vault local storage never syncs to other devices. */
export const DEVICE_NAME_STORAGE_KEY = "vaultwire:device-name:v1";

/** Longest wait for Capacitor `Device.getInfo()`, so a hung native call cannot block plugin load. */
const DEVICE_INFO_TIMEOUT_MS = 2_000;

/** Obsidian Platform flags that select the device family. */
export interface PlatformFlags {
	isDesktopApp: boolean;
	isIosApp: boolean;
	isAndroidApp: boolean;
	isTablet: boolean;
	isMacOS: boolean;
	isWin: boolean;
	isLinux: boolean;
}

/** Vault local storage methods from the Obsidian `App`. */
export interface DeviceNameStorage {
	/** Returns the stored value, or null when the key is absent. */
	loadLocalStorage(key: string): unknown;
	/** Writes the value for this vault on this device only. */
	saveLocalStorage(key: string, value: unknown): unknown;
}

/** Maps Obsidian Platform flags to one device family. Mobile flags win over desktop flags. */
export function devicePlatform(flags: PlatformFlags): DevicePlatform {
	if (flags.isIosApp) return flags.isTablet ? "ipad" : "iphone";
	if (flags.isAndroidApp) return "android";
	if (flags.isDesktopApp && flags.isMacOS) return "mac";
	if (flags.isDesktopApp && flags.isWin) return "windows";
	if (flags.isDesktopApp && flags.isLinux) return "linux";
	return "unknown";
}

/**
 * Builds guarded readers for undocumented host APIs.
 * `app` is the Obsidian App and `scope` is the global object (window in Obsidian).
 * Every reader checks types at each step and returns null when the API is absent or fails.
 */
export function createDeviceNameProbes(
	app: unknown,
	flags: PlatformFlags,
	scope: unknown = globalThis,
): DeviceNameProbes {
	const platform = devicePlatform(flags);
	return {
		platform,
		syncDeviceName: () =>
			guarded(() => {
				const name = property(
					app,
					"internalPlugins",
					"plugins",
					"sync",
					"instance",
					"deviceName",
				);
				return typeof name === "string" ? name : null;
			}),
		hostname: () =>
			guarded(() => {
				if (!flags.isDesktopApp) return null;
				const load = property(scope, "require");
				if (typeof load !== "function") return null;
				const os: unknown = load("os");
				const hostname = property(os, "hostname");
				if (typeof hostname !== "function") return null;
				const value: unknown = hostname.call(os);
				return typeof value === "string" ? value : null;
			}),
		deviceInfo: async () => {
			if (!flags.isIosApp && !flags.isAndroidApp) return null;
			try {
				const device = property(scope, "Capacitor", "Plugins", "Device");
				const getInfo = property(device, "getInfo");
				if (typeof getInfo !== "function") return null;
				return await withTimeout(
					Promise.resolve(getInfo.call(device)),
					DEVICE_INFO_TIMEOUT_MS,
				);
			} catch {
				return null;
			}
		},
		randomSuffix: () => randomHex(2),
	};
}

/** Reads the stored record. A missing, unreadable, or malformed record gives null. */
export function readDeviceNameRecord(
	storage: DeviceNameStorage,
): DeviceNameRecord | null {
	try {
		return parseDeviceNameRecord(
			storage.loadLocalStorage(DEVICE_NAME_STORAGE_KEY),
		);
	} catch {
		return null;
	}
}

/**
 * Writes the record to vault local storage, then reads it back.
 * Throws when the write fails or the read-back differs.
 */
export async function saveDeviceNameRecord(
	storage: DeviceNameStorage,
	record: DeviceNameRecord,
): Promise<void> {
	await storage.saveLocalStorage(DEVICE_NAME_STORAGE_KEY, { ...record });
	const saved = readDeviceNameRecord(storage);
	if (saved?.name !== record.name || saved.source !== record.source)
		throw new Error("Device name did not verify");
}

/**
 * Returns the name for this device and saves a newly computed record once.
 * A failed save does not stop plugin load. The next load then computes the name again.
 */
export async function loadDeviceName(
	app: DeviceNameStorage,
	flags: PlatformFlags,
	scope: unknown = globalThis,
): Promise<string> {
	const { record, created } = await resolveDeviceName(
		readDeviceNameRecord(app),
		createDeviceNameProbes(app, flags, scope),
	);
	if (created) await saveDeviceNameRecord(app, record).catch(() => undefined);
	return record.name;
}

/** Runs one reader and turns an exception into null. */
function guarded<T>(read: () => T | null): T | null {
	try {
		return read();
	} catch {
		return null;
	}
}

/** Follows property names through unknown objects and functions. Returns undefined at the first gap. */
function property(value: unknown, ...keys: string[]): unknown {
	let current = value;
	for (const key of keys) {
		if (
			(typeof current !== "object" && typeof current !== "function") ||
			current === null
		)
			return undefined;
		current = (current as Record<string, unknown>)[key];
	}
	return current;
}

/** Settles with the promise result, or with null after `milliseconds`. */
async function withTimeout<T>(
	promise: Promise<T>,
	milliseconds: number,
): Promise<T | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), milliseconds);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** Returns `bytes` random bytes as lowercase hexadecimal. Uses Math.random when Web Crypto is absent. */
function randomHex(bytes: number): string {
	const values = new Uint8Array(bytes);
	if (typeof globalThis.crypto?.getRandomValues === "function")
		globalThis.crypto.getRandomValues(values);
	else
		for (let index = 0; index < bytes; index += 1)
			values[index] = Math.floor(Math.random() * 256);
	return Array.from(values, (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");
}
