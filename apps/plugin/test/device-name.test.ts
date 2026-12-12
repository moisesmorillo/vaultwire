import { describe, expect, it } from "vitest";
import {
	type DeviceNameProbes,
	marketingNameForModel,
	resolveDeviceName,
	sanitizeDeviceName,
} from "../src/device-name";

/** Builds probes that report nothing, so each test enables only the source it checks. */
function probes(overrides: Partial<DeviceNameProbes> = {}): DeviceNameProbes {
	return {
		platform: "mac",
		syncDeviceName: () => null,
		hostname: () => null,
		deviceInfo: async () => null,
		randomSuffix: () => "a1b2",
		...overrides,
	};
}

describe("sanitizeDeviceName", () => {
	it("removes control characters, collapses spaces, and trims", () => {
		expect(sanitizeDeviceName("  Work\u0000 \t Mac\u007f\n ")).toBe("Work Mac");
	});

	it("removes format and private-use characters such as bidi overrides", () => {
		expect(sanitizeDeviceName("Mac‮fdp.exe​")).toBe("Macfdp.exe");
	});

	it("replaces characters that are not safe in conflict copy file names", () => {
		expect(sanitizeDeviceName('a/b\\c:d*e?f"g<h>i|j#k^l[m]n')).toBe(
			"a-b-c-d-e-f-g-h-i-j-k-l-m-n",
		);
	});

	it("keeps at most 80 UTF-16 code units without a split surrogate pair", () => {
		expect(sanitizeDeviceName("x".repeat(81))).toBe("x".repeat(80));
		const name = sanitizeDeviceName(`${"x".repeat(79)}😀`);
		expect(name).toBe("x".repeat(79));
	});

	it("returns null for empty and non-string values", () => {
		expect(sanitizeDeviceName("  \u0001 ")).toBeNull();
		expect(sanitizeDeviceName(undefined)).toBeNull();
		expect(sanitizeDeviceName(42)).toBeNull();
	});
});

describe("marketingNameForModel", () => {
	it("maps known iPad and iPhone identifiers", () => {
		expect(marketingNameForModel("iPad16,3")).toBe("iPad Pro 11-inch (M4)");
		expect(marketingNameForModel("iPad16,4")).toBe("iPad Pro 11-inch (M4)");
		expect(marketingNameForModel("iPad16,5")).toBe("iPad Pro 13-inch (M4)");
		expect(marketingNameForModel("iPad16,6")).toBe("iPad Pro 13-inch (M4)");
		expect(marketingNameForModel("iPhone17,1")).toBe("iPhone 16 Pro");
	});

	it("returns null for an unknown identifier", () => {
		expect(marketingNameForModel("iPad99,1")).toBeNull();
	});
});

describe("resolveDeviceName", () => {
	it("keeps a hand-edited name before every computed source", async () => {
		const result = await resolveDeviceName(
			{ name: "Obsidian desktop", source: "edited" },
			probes({ syncDeviceName: () => "Sync name" }),
		);
		expect(result).toEqual({
			record: { name: "Obsidian desktop", source: "edited" },
			created: false,
		});
	});

	it("keeps a stored computed name, so a device never renames itself", async () => {
		const result = await resolveDeviceName(
			{ name: "Studio Mac", source: "computed" },
			probes({ syncDeviceName: () => "Sync name" }),
		);
		expect(result).toEqual({
			record: { name: "Studio Mac", source: "computed" },
			created: false,
		});
	});

	it("computes a new name for an old default or an invalid record", async () => {
		for (const stored of [
			{ name: "Obsidian mobile", source: "computed" },
			{ name: "Obsidian desktop", source: "computed" },
			{ name: "Studio", source: "unknown" },
			"Studio",
			null,
		]) {
			const result = await resolveDeviceName(
				stored,
				probes({ hostname: () => "studio.local" }),
			);
			expect(result).toEqual({
				record: { name: "studio", source: "computed" },
				created: true,
			});
		}
	});

	it("uses the Obsidian Sync device name first", async () => {
		const result = await resolveDeviceName(
			null,
			probes({
				syncDeviceName: () => "  Desk\u0007 ",
				hostname: () => "studio",
			}),
		);
		expect(result.record.name).toBe("Desk");
	});

	it("moves past an empty or failing Sync name to the host name", async () => {
		for (const syncDeviceName of [
			() => "",
			() => {
				throw new Error("internal API changed");
			},
		]) {
			const result = await resolveDeviceName(
				null,
				probes({ syncDeviceName, hostname: () => "Studio.LOCAL" }),
			);
			expect(result.record.name).toBe("Studio");
		}
	});

	it("keeps host name case and removes only a trailing .local", async () => {
		const result = await resolveDeviceName(
			null,
			probes({ platform: "windows", hostname: () => "DESKTOP-AB.local.lan" }),
		);
		expect(result.record.name).toBe("DESKTOP-AB.local.lan");
	});

	it("uses the Android name, then manufacturer and model", async () => {
		const named = await resolveDeviceName(
			null,
			probes({
				platform: "android",
				deviceInfo: async () => ({
					name: "Pixel of mine",
					manufacturer: "Google",
					model: "Pixel 8",
				}),
			}),
		);
		expect(named.record.name).toBe("Pixel of mine");
		const unnamed = await resolveDeviceName(
			null,
			probes({
				platform: "android",
				deviceInfo: async () => ({ manufacturer: "Google", model: "Pixel 8" }),
			}),
		);
		expect(unnamed.record.name).toBe("Google Pixel 8");
		const repeated = await resolveDeviceName(
			null,
			probes({
				platform: "android",
				deviceInfo: async () => ({
					name: "",
					manufacturer: "samsung",
					model: "Samsung SM-S918B",
				}),
			}),
		);
		expect(repeated.record.name).toBe("Samsung SM-S918B");
	});

	it("uses a specific iOS name, else the marketing name of the model", async () => {
		const named = await resolveDeviceName(
			null,
			probes({
				platform: "ipad",
				deviceInfo: async () => ({ name: "Kitchen iPad", model: "iPad16,3" }),
			}),
		);
		expect(named.record.name).toBe("Kitchen iPad");
		for (const generic of ["iPad", "ipad", "iPhone", "iPod touch"]) {
			const mapped = await resolveDeviceName(
				null,
				probes({
					platform: "ipad",
					deviceInfo: async () => ({ name: generic, model: "iPad16,5" }),
				}),
			);
			expect(mapped.record.name).toBe("iPad Pro 13-inch (M4)");
		}
	});

	it("shows an unknown iOS model with its family and identifier", async () => {
		const ipad = await resolveDeviceName(
			null,
			probes({
				platform: "ipad",
				deviceInfo: async () => ({ name: "iPad", model: "iPad99,1" }),
			}),
		);
		expect(ipad.record.name).toBe("iPad (iPad99,1)");
		const phone = await resolveDeviceName(
			null,
			probes({
				platform: "iphone",
				deviceInfo: async () => ({ name: "iPhone", model: "iPhone99,9" }),
			}),
		);
		expect(phone.record.name).toBe("iPhone (iPhone99,9)");
	});

	it("does not call desktop or mobile sources on the wrong platform", async () => {
		const mobile = await resolveDeviceName(
			null,
			probes({ platform: "ipad", hostname: () => "should-not-use" }),
		);
		expect(mobile.record.name).toBe("iPad · a1b2");
		const desktop = await resolveDeviceName(
			null,
			probes({
				platform: "linux",
				deviceInfo: async () => ({ name: "should-not-use" }),
			}),
		);
		expect(desktop.record.name).toBe("Linux · a1b2");
	});

	it("uses the platform label and a random suffix as the last resort", async () => {
		const cases = [
			["mac", "Mac"],
			["windows", "Windows"],
			["linux", "Linux"],
			["iphone", "iPhone"],
			["ipad", "iPad"],
			["android", "Android"],
			["unknown", "Obsidian"],
		] as const;
		for (const [platform, label] of cases) {
			const result = await resolveDeviceName(
				null,
				probes({
					platform,
					hostname: () => {
						throw new Error("Node is not available");
					},
					deviceInfo: async () => {
						throw new Error("Capacitor is not available");
					},
				}),
			);
			expect(result).toEqual({
				record: { name: `${label} · a1b2`, source: "computed" },
				created: true,
			});
		}
	});
});
