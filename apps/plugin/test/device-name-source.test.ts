import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createDeviceNameProbes,
	DEVICE_NAME_STORAGE_KEY,
	devicePlatform,
	loadDeviceName,
	readDeviceNameRecord,
	saveDeviceNameRecord,
} from "../src/infrastructure/device-name-source";

/** Platform flags that Obsidian exposes, all false unless a test selects one. */
type PlatformFlags = Parameters<typeof devicePlatform>[0];

/** Creates platform flags with only the selected values set. */
function flags(values: Partial<PlatformFlags> = {}): PlatformFlags {
	return {
		isDesktopApp: false,
		isIosApp: false,
		isAndroidApp: false,
		isTablet: false,
		isMacOS: false,
		isWin: false,
		isLinux: false,
		...values,
	};
}

/** In-memory vault local storage with optional failure and read-back corruption. */
function storageApp(
	extra: Record<string, unknown> = {},
	options: { failSave?: boolean; corrupt?: boolean } = {},
) {
	const values = new Map<string, unknown>();
	return {
		values,
		app: {
			...extra,
			loadLocalStorage: (key: string) => values.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => {
				if (options.failSave) throw new Error("local storage write failed");
				values.set(
					key,
					options.corrupt ? { name: "other", source: "computed" } : value,
				);
			},
		},
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe("devicePlatform", () => {
	it("maps Obsidian platform flags to one device platform", () => {
		expect(devicePlatform(flags({ isIosApp: true }))).toBe("iphone");
		expect(devicePlatform(flags({ isIosApp: true, isTablet: true }))).toBe(
			"ipad",
		);
		expect(devicePlatform(flags({ isAndroidApp: true }))).toBe("android");
		expect(devicePlatform(flags({ isDesktopApp: true, isMacOS: true }))).toBe(
			"mac",
		);
		expect(devicePlatform(flags({ isDesktopApp: true, isWin: true }))).toBe(
			"windows",
		);
		expect(devicePlatform(flags({ isDesktopApp: true, isLinux: true }))).toBe(
			"linux",
		);
		expect(devicePlatform(flags())).toBe("unknown");
	});
});

describe("createDeviceNameProbes", () => {
	it("reads the Obsidian Sync device name only through a guarded path", () => {
		const withSync = createDeviceNameProbes(
			{
				internalPlugins: {
					plugins: { sync: { instance: { deviceName: "Desk" } } },
				},
			},
			flags({ isDesktopApp: true, isMacOS: true }),
			{},
		);
		expect(withSync.syncDeviceName()).toBe("Desk");
		for (const app of [
			{},
			{ internalPlugins: null },
			{ internalPlugins: { plugins: {} } },
			{
				internalPlugins: { plugins: { sync: { instance: { deviceName: 7 } } } },
			},
		])
			expect(
				createDeviceNameProbes(app, flags(), {}).syncDeviceName(),
			).toBeNull();
		const throwing = {
			/** Simulates a changed internal API that throws on access. */
			get internalPlugins(): unknown {
				throw new Error("internal API changed");
			},
		};
		expect(createDeviceNameProbes(throwing, flags(), {}).syncDeviceName()).toBe(
			null,
		);
	});

	it("reads the desktop host name through the Node require function", () => {
		const scope = {
			require: (module: string) =>
				module === "os" ? { hostname: () => "studio.local" } : null,
		};
		const desktop = flags({ isDesktopApp: true, isMacOS: true });
		expect(createDeviceNameProbes({}, desktop, scope).hostname()).toBe(
			"studio.local",
		);
		expect(createDeviceNameProbes({}, desktop, {}).hostname()).toBeNull();
		expect(
			createDeviceNameProbes({}, desktop, {
				require: () => {
					throw new Error("module not found");
				},
			}).hostname(),
		).toBeNull();
		expect(
			createDeviceNameProbes({}, desktop, { require: () => ({}) }).hostname(),
		).toBeNull();
		expect(
			createDeviceNameProbes({}, flags({ isIosApp: true }), scope).hostname(),
		).toBeNull();
	});

	it("reads Capacitor device information only on mobile", async () => {
		const info = { name: "Kitchen iPad", model: "iPad16,3" };
		const scope = {
			Capacitor: { Plugins: { Device: { getInfo: async () => info } } },
		};
		const ipad = flags({ isIosApp: true, isTablet: true });
		await expect(
			createDeviceNameProbes({}, ipad, scope).deviceInfo(),
		).resolves.toEqual(info);
		await expect(
			createDeviceNameProbes({}, ipad, {}).deviceInfo(),
		).resolves.toBeNull();
		await expect(
			createDeviceNameProbes({}, ipad, {
				Capacitor: { Plugins: { Device: { getInfo: "not a function" } } },
			}).deviceInfo(),
		).resolves.toBeNull();
		await expect(
			createDeviceNameProbes({}, ipad, {
				Capacitor: {
					Plugins: {
						Device: {
							getInfo: async () => {
								throw new Error("plugin missing");
							},
						},
					},
				},
			}).deviceInfo(),
		).resolves.toBeNull();
		await expect(
			createDeviceNameProbes(
				{},
				flags({ isDesktopApp: true, isMacOS: true }),
				scope,
			).deviceInfo(),
		).resolves.toBeNull();
	});

	it("stops waiting for Capacitor after a bounded time", async () => {
		vi.useFakeTimers();
		const probe = createDeviceNameProbes({}, flags({ isAndroidApp: true }), {
			Capacitor: {
				Plugins: { Device: { getInfo: () => new Promise(() => undefined) } },
			},
		});
		const pending = probe.deviceInfo();
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(pending).resolves.toBeNull();
	});

	it("makes a four-character lowercase hexadecimal suffix", () => {
		const suffix = createDeviceNameProbes({}, flags(), {}).randomSuffix();
		expect(suffix).toMatch(/^[0-9a-f]{4}$/);
	});
});

describe("device name record", () => {
	it("round-trips a valid record under the device-local key", async () => {
		const { app, values } = storageApp();
		await saveDeviceNameRecord(app, { name: "Studio", source: "edited" });
		expect([...values.keys()]).toEqual([DEVICE_NAME_STORAGE_KEY]);
		expect(readDeviceNameRecord(app)).toEqual({
			name: "Studio",
			source: "edited",
		});
	});

	it("rejects a save whose read-back differs", async () => {
		const { app } = storageApp({}, { corrupt: true });
		await expect(
			saveDeviceNameRecord(app, { name: "Studio", source: "edited" }),
		).rejects.toThrow("Device name did not verify");
	});

	it("computes and saves a name once when no record exists", async () => {
		const instance = { deviceName: "Desk" };
		const { app } = storageApp({
			internalPlugins: { plugins: { sync: { instance } } },
		});
		const platform = flags({ isDesktopApp: true, isMacOS: true });
		await expect(loadDeviceName(app, platform, {})).resolves.toBe("Desk");
		expect(readDeviceNameRecord(app)).toEqual({
			name: "Desk",
			source: "computed",
		});
		instance.deviceName = "Renamed";
		await expect(loadDeviceName(app, platform, {})).resolves.toBe("Desk");
	});

	it("keeps an edited record without a new save", async () => {
		const { app, values } = storageApp();
		values.set(DEVICE_NAME_STORAGE_KEY, { name: "Mine", source: "edited" });
		const save = vi.spyOn(app, "saveLocalStorage");
		await expect(loadDeviceName(app, flags(), {})).resolves.toBe("Mine");
		expect(save).not.toHaveBeenCalled();
	});

	it("returns the computed name when the local save fails", async () => {
		const { app } = storageApp(
			{
				internalPlugins: {
					plugins: { sync: { instance: { deviceName: "Desk" } } },
				},
			},
			{ failSave: true },
		);
		await expect(loadDeviceName(app, flags(), {})).resolves.toBe("Desk");
	});
});
