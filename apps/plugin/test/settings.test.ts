import { afterEach, describe, expect, it, vi } from "vitest";
import { getAttentionKey } from "../src/sync/attention";
import { DeviceJournal } from "../src/sync/device-journal";
import { projectSyncStatus } from "../src/sync/sync-status";
import {
	type FakeElement,
	fakeDocument,
	resetFakeDocument,
} from "../test/fake-dom";

/** Captured text input and callback used by the settings control mock. */
interface CapturedText {
	value: string;
	placeholder: string;
	disabled: boolean;
	focused: number;
	blur: (() => Promise<void>) | null;
}

/** Captured button label and action used by the settings control mock. */
interface CapturedButton {
	label: string;
	disabled: boolean;
	onClick: (() => void | Promise<void>) | null;
}

/** Captured toggle state and change handler used by the settings control mock. */
interface CapturedToggle {
	value: boolean;
	disabled: boolean;
	onChange: ((value: boolean) => Promise<void>) | null;
}

/** Captured settings row and the controls rendered for its owner decision. */
interface CapturedSetting {
	name: string;
	description: string;
	text: CapturedText | null;
	buttons: CapturedButton[];
	toggles: CapturedToggle[];
	/** Element that the production code gave to the Setting constructor. */
	container: FakeElement;
}

const host = vi.hoisted(() => ({
	controls: [] as CapturedSetting[],
	root: null as FakeElement | null,
	isMobile: true,
}));

vi.mock("obsidian", async () => {
	const dom = await import("../test/fake-dom");
	return {
		Platform: {
			/** Exposes the selected host text mode to the settings module. */
			get isMobile() {
				return host.isMobile;
			},
		},
		PluginSettingTab: class {
			containerEl: HTMLElement;

			/** Creates the tab container. Its `empty` also forgets the captured rows. */
			constructor() {
				const container = new dom.FakeElement("div");
				const empty = container.empty.bind(container);
				container.empty = () => {
					host.controls.splice(0);
					empty();
				};
				host.root = container;
				this.containerEl = container as unknown as HTMLElement;
			}
		},
		Setting: class {
			private readonly row: CapturedSetting;

			/** Starts one captured row for the Obsidian Setting chain. */
			constructor(container: HTMLElement) {
				const parent = container as unknown as FakeElement;
				parent.append(new dom.FakeElement("div"));
				this.row = {
					name: "",
					description: "",
					text: null,
					buttons: [],
					toggles: [],
					container: parent,
				};
				host.controls.push(this.row);
			}

			/** Captures the visible row name. */
			setName(name: string): this {
				this.row.name = name;
				return this;
			}

			/** Captures the visible row description. */
			setDesc(description: string): this {
				this.row.description = description;
				return this;
			}

			/** Captures input values and the blur handler. */
			addText(callback: (text: CapturedTextControl) => void): this {
				const captured: CapturedText = {
					value: "",
					placeholder: "",
					disabled: false,
					focused: 0,
					blur: null,
				};
				const control: CapturedTextControl = {
					inputEl: {
						addEventListener: (event, listener) => {
							if (event === "blur") captured.blur = listener;
						},
						focus: () => {
							captured.focused += 1;
						},
					},
					setDisabled: (disabled) => {
						captured.disabled = disabled;
						return control;
					},
					setPlaceholder: (value) => {
						captured.placeholder = value;
						return control;
					},
					setValue: (value) => {
						captured.value = value;
						return control;
					},
					getValue: () => captured.value,
				};
				callback(control);
				this.row.text = captured;
				return this;
			}

			/** Captures toggle state and asynchronous change handlers. */
			addToggle(callback: (toggle: CapturedToggleControl) => void): this {
				const captured: CapturedToggle = {
					value: false,
					disabled: false,
					onChange: null,
				};
				const control: CapturedToggleControl = {
					setValue: (value) => {
						captured.value = value;
						return control;
					},
					setDisabled: (disabled) => {
						captured.disabled = disabled;
						return control;
					},
					onChange: (handler) => {
						captured.onChange = handler;
						return control;
					},
				};
				callback(control);
				this.row.toggles.push(captured);
				return this;
			}

			/** Captures button labels, state changes, and click handlers. */
			addButton(callback: (button: CapturedButtonControl) => void): this {
				const captured: CapturedButton = {
					label: "",
					disabled: false,
					onClick: null,
				};
				const control: CapturedButtonControl = {
					setButtonText: (label) => {
						captured.label = label;
						return control;
					},
					onClick: (handler) => {
						captured.onClick = handler;
						return control;
					},
					setDisabled: (disabled) => {
						captured.disabled = disabled;
						return control;
					},
				};
				callback(control);
				this.row.buttons.push(captured);
				return this;
			}
		},
	};
});

/** Text methods exposed by the mock control to the production settings tab. */
interface CapturedTextControl {
	inputEl: {
		/** Stores the blur callback that controls server URL persistence. */
		addEventListener(event: string, listener: () => Promise<void>): void;
		/** Counts focus requests from the Edit name action. */
		focus(): void;
	};
	/** Sets the synthetic disabled state. */
	setDisabled(disabled: boolean): CapturedTextControl;
	/** Sets the example HTTPS service origin. */
	setPlaceholder(value: string): CapturedTextControl;
	/** Sets the current value shown in the synthetic input. */
	setValue(value: string): CapturedTextControl;
	/** Returns the current synthetic input value. */
	getValue(): string;
}

/** Toggle methods exposed by the mock control to the production settings tab. */
interface CapturedToggleControl {
	/** Sets the synthetic toggle value. */
	setValue(value: boolean): CapturedToggleControl;
	/** Sets the synthetic disabled state. */
	setDisabled(disabled: boolean): CapturedToggleControl;
	/** Stores the callback for a user change. */
	onChange(handler: (value: boolean) => Promise<void>): CapturedToggleControl;
}

/** Button methods exposed by the mock control to the production settings tab. */
interface CapturedButtonControl {
	/** Sets the label shown by the synthetic button. */
	setButtonText(label: string): CapturedButtonControl;
	/** Stores the settings action for later test invocation. */
	onClick(handler: () => void | Promise<void>): CapturedButtonControl;
	/** Sets the synthetic disabled state. */
	setDisabled(disabled: boolean): CapturedButtonControl;
}

import type { App, Plugin } from "obsidian";
import type { DeviceSession } from "../src/auth/device-session";
import type { CredentialStorage } from "../src/infrastructure/credential-storage";
import {
	normalizeServerUrlInput,
	type VaultwireSettings,
	VaultwireSettingTab,
} from "../src/settings";

/** Returns the tab container of the current test. Throws before a tab exists. */
function root(): FakeElement {
	if (!host.root) throw new Error("The settings tab was not created");
	return host.root;
}

/** Text of each visible element of the tab that holds text of its own. */
function texts(): string[] {
	return root().texts();
}

/** First attached element without children whose text passes the test, or undefined. */
function leaf(test: (text: string) => boolean): FakeElement | undefined {
	return root()
		.descendants()
		.find(
			(element) => element.children.length === 0 && test(element.textContent),
		);
}

/** Attached authorization links. A removed link is not in the list. */
function authorizationLinks(): FakeElement[] {
	return root().querySelectorAll("a");
}

afterEach(() => {
	vi.unstubAllGlobals();
	resetFakeDocument();
});

/** Creates a settings tab with safe synthetic controller and storage effects. */
function createTab() {
	vi.stubGlobal("document", fakeDocument);
	host.controls.splice(0);
	host.root = null;
	host.isMobile = true;
	const settings: VaultwireSettings = {
		serverUrl: "https://service.test",
		deviceName: "Studio Mac",
		coexistenceMode: false,
		settingsSync: {
			enabled: false,
			appearance: true,
			core: true,
			communityPlugins: true,
		},
	};
	let status: "connected" | "disconnected" = "connected";
	let authorizationUrl: string | null = "https://auth.test/consent";
	let session = {
		connect: vi.fn().mockResolvedValue("https://auth.test/consent"),
		getAuthorizationUrl: vi.fn(() => authorizationUrl),
		cancel: vi.fn(() => {
			authorizationUrl = null;
		}),
	} as unknown as DeviceSession;
	const credentials = {
		warning: "tokens stored unencrypted on this device",
	} as CredentialStorage;
	const updates: string[] = [];
	const deviceNameUpdates: string[] = [];
	const coexistenceUpdates: boolean[] = [];
	const settingsPolicyUpdates: Array<{
		enabled: boolean;
		appearance: boolean;
		core: boolean;
		communityPlugins: boolean;
	}> = [];
	let rejectSettingsPolicyUpdate = false;
	let rejectCoexistenceUpdate = false;
	let rejectUpdate = false;
	let rejectDeviceNameUpdate = false;
	const tab = new VaultwireSettingTab(
		{} as App,
		{} as Plugin,
		settings,
		() => session,
		credentials,
		async (url) => {
			updates.push(url);
			if (rejectUpdate) throw new Error("synthetic save failure");
		},
		async (name) => {
			deviceNameUpdates.push(name);
			if (rejectDeviceNameUpdate)
				throw new Error("synthetic name save failure");
		},
		async (enabled) => {
			coexistenceUpdates.push(enabled);
			if (rejectCoexistenceUpdate)
				throw new Error("synthetic coexistence save failure");
		},
		() => status,
		undefined,
		undefined,
		async (policy) => {
			settingsPolicyUpdates.push({ ...policy });
			if (rejectSettingsPolicyUpdate)
				throw new Error("synthetic settings policy save failure");
		},
	);
	tab.display();
	return {
		tab,
		settings,
		session,
		updates,
		deviceNameUpdates,
		coexistenceUpdates,
		settingsPolicyUpdates,
		setRejectSettingsPolicyUpdate: (value: boolean) => {
			rejectSettingsPolicyUpdate = value;
		},
		setRejectCoexistenceUpdate: (value: boolean) => {
			rejectCoexistenceUpdate = value;
		},
		setStatus: (value: "connected" | "disconnected") => {
			status = value;
		},
		setRejectUpdate: (value: boolean) => {
			rejectUpdate = value;
		},
		setRejectDeviceNameUpdate: (value: boolean) => {
			rejectDeviceNameUpdate = value;
		},
		setAuthorizationUrl: (value: string | null) => {
			authorizationUrl = value;
		},
		setSession: (value: DeviceSession) => {
			session = value;
		},
	};
}

describe("normalizeServerUrlInput", () => {
	it("accepts an origin with or without /v1 and a trailing slash", () => {
		for (const input of [
			"https://service.test",
			"  https://service.test/  ",
			"https://service.test/v1",
			"https://service.test/v1/",
			"https://service.test//v1//",
		])
			expect(normalizeServerUrlInput(input)).toBe("https://service.test");
	});

	it("keeps other paths so origin validation still rejects them", () => {
		expect(normalizeServerUrlInput("https://service.test/v2")).toBe(
			"https://service.test/v2",
		);
		expect(normalizeServerUrlInput("https://service.test/api/v1")).toBe(
			"https://service.test/api",
		);
	});
});

describe("VaultwireSettingTab", () => {
	it("returns the sync projection to settled after durable attention dismissal", async () => {
		let state: unknown = null;
		const journal = await DeviceJournal.open({
			readState: async () => state,
			writeState: async (next) => {
				state = structuredClone(next);
			},
			readPayload: async () => new Uint8Array(),
			writePayload: async () => undefined,
		});
		await journal.resetEpoch("e".repeat(32));
		await journal.setCursor("e".repeat(32), 0);
		await journal.recordAttention(
			"notes/a.md",
			"Local text met newer remote content",
		);
		const attention = journal.snapshot().attention[0];
		if (!attention) throw new Error("Expected attention item before dismissal");
		const key = getAttentionKey(attention);

		await journal.dismissAttention(key);
		const projection = projectSyncStatus({
			state: journal.snapshot(),
			session: "connected",
			head: { epoch: "e".repeat(32), head_seq: 0 },
			persisted: true,
			active: false,
			paused: false,
			revoked: false,
		});

		expect(projection.state).toBe("settled");
		expect(projection.attention).toEqual([]);
	});
	it("defaults coexistence off and restores the saved value after a failed write", async () => {
		const test = createTab();
		const row = host.controls.find((item) => item.name === "Coexistence mode");
		expect(row?.toggles[0]?.value).toBe(false);
		test.setRejectCoexistenceUpdate(true);
		await row?.toggles[0]?.onChange?.(true);
		expect(row?.toggles[0]?.value).toBe(false);
		test.setRejectCoexistenceUpdate(false);
		await row?.toggles[0]?.onChange?.(true);
		expect(test.settings.coexistenceMode).toBe(true);
		expect(test.coexistenceUpdates).toEqual([true, true]);
	});

	it("defaults the settings master off and saves each category switch", async () => {
		const test = createTab();
		const master = host.controls.find(
			(row) => row.name === "Sync settings categories",
		);
		const appearance = host.controls.find((row) => row.name === "Appearance");
		const core = host.controls.find((row) => row.name === "Core");
		const plugins = host.controls.find(
			(row) => row.name === "Community plugins",
		);
		expect(master?.toggles[0]).toMatchObject({ value: false, disabled: false });
		expect(appearance?.toggles[0]).toMatchObject({
			value: true,
			disabled: true,
		});
		expect(core?.toggles[0]).toMatchObject({ value: true, disabled: true });
		expect(plugins?.toggles[0]).toMatchObject({ value: true, disabled: true });
		await master?.toggles[0]?.onChange?.(true);
		expect(test.settings.settingsSync.enabled).toBe(true);
		expect(test.settingsPolicyUpdates[0]).toEqual({
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		});
	});

	it("restores the settings master after a failed save", async () => {
		const test = createTab();
		const master = host.controls.find(
			(row) => row.name === "Sync settings categories",
		);
		test.setRejectSettingsPolicyUpdate(true);
		await master?.toggles[0]?.onChange?.(true);
		expect(master?.toggles[0]?.value).toBe(false);
		expect(test.settings.settingsSync.enabled).toBe(false);
	});

	it("renders the device name read-only with an Edit name action", () => {
		createTab();
		const deviceName = host.controls.find((row) => row.name === "Device name");
		expect(deviceName?.text?.value).toBe("Studio Mac");
		expect(deviceName?.text?.disabled).toBe(true);
		expect(deviceName?.buttons.map((button) => button.label)).toEqual([
			"Edit name",
		]);
	});

	it("ignores a blur while the device name is read-only", async () => {
		const test = createTab();
		const input = host.controls[1]?.text;
		if (!input?.blur)
			throw new Error("Device name blur handler was not attached");
		input.value = "unexpected";
		await input.blur();
		expect(test.deviceNameUpdates).toEqual([]);
		expect(test.settings.deviceName).toBe("Studio Mac");
	});

	it("shows the Server URL with the /v1 path", () => {
		createTab();
		const server = host.controls.find((row) => row.name === "Server URL");
		expect(server?.text?.value).toBe("https://service.test/v1");
		expect(server?.description).toContain("/v1");
	});

	it("has no memory setting", () => {
		createTab();
		expect(host.controls.some((row) => row.name === "Memory")).toBe(false);
	});

	it("renders safe status and connect and cancel actions", async () => {
		const test = createTab();
		expect(host.controls.map((row) => row.name)).toEqual([
			"Server URL",
			"Device name",
			"Coexistence mode",
			"Device connection",
			"Sync settings categories",
			"Appearance",
			"Core",
			"Community plugins",
		]);
		expect(host.controls[3]?.buttons.map((button) => button.label)).toEqual([
			"Connect",
			"Cancel",
		]);
		expect(texts()).toContain("Status: connected");
		expect(texts()).toContain("tokens stored unencrypted on this device");
		await host.controls[3]?.buttons[0]?.onClick?.();
		const authorizationLink = authorizationLinks()[0];
		expect(authorizationLink?.textContent).toBe("Open authorization page");
		expect(authorizationLink).toMatchObject({
			href: "https://auth.test/consent",
			target: "_blank",
			rel: "noopener noreferrer",
		});
		expect(texts()).toContain("Use Open authorization page to continue.");
		host.controls[3]?.buttons[1]?.onClick?.();
		expect(test.session.connect).toHaveBeenCalledOnce();
		expect(test.session.cancel).toHaveBeenCalledOnce();
		test.setStatus("disconnected");
		test.tab.refreshStatus();
		const status = leaf((text) => text.startsWith("Status:"));
		expect(status?.textContent).toBe("Status: disconnected");
		expect(status?.textContent).not.toContain("token");
	});

	it("removes stale authorization instructions after cancellation", async () => {
		const test = createTab();
		await host.controls[3]?.buttons[0]?.onClick?.();
		const instructions = leaf((text) =>
			text.includes("Use Open authorization page"),
		);
		const link = authorizationLinks()[0];
		expect(instructions).toBeDefined();
		expect(link).toBeDefined();
		test.session.cancel();
		test.tab.refreshStatus();
		expect(instructions?.textContent).toBe("");
		expect(link?.isWithin(root())).toBe(false);
		expect(authorizationLinks()).toEqual([]);
	});

	it("clears instructions after callback completion or expiry", async () => {
		for (const reason of ["callback", "expiry"]) {
			const test = createTab();
			await host.controls[3]?.buttons[0]?.onClick?.();
			const instructions = leaf((text) =>
				text.includes("Use Open authorization page"),
			);
			expect(instructions, reason).toBeDefined();
			test.setAuthorizationUrl(null);
			test.tab.refreshStatus();
			expect(instructions?.textContent, reason).toBe("");
		}
	});

	it("fences link clicks against cancellation, replacement, and expiry", async () => {
		const test = createTab();
		await host.controls[3]?.buttons[0]?.onClick?.();
		const link = authorizationLinks()[0];
		if (!link) throw new Error("Authorization link was not rendered");
		expect(link.click()).toBe(true);
		test.setAuthorizationUrl("https://auth.test/replacement");
		expect(link.click()).toBe(false);
		test.setAuthorizationUrl("https://auth.test/consent");
		test.session.cancel();
		expect(link.click()).toBe(false);
		test.setAuthorizationUrl(null);
		expect(link.click()).toBe(false);
	});

	it("ignores a stale connection failure after a newer action succeeds", async () => {
		const test = createTab();
		test.setAuthorizationUrl(null);
		let rejectFirst!: (reason: Error) => void;
		const firstConnection = new Promise<string>((_resolve, reject) => {
			rejectFirst = reject;
		});
		vi.mocked(test.session.connect).mockReturnValueOnce(firstConnection);
		const firstClick = host.controls[3]?.buttons[0]?.onClick?.();
		test.tab.display();
		const secondClick = host.controls[3]?.buttons[0]?.onClick?.();
		test.setAuthorizationUrl("https://auth.test/new-consent");
		await secondClick;
		const message = leaf((text) =>
			text.includes("Use Open authorization page"),
		);
		if (!message)
			throw new Error("Current authorization instructions were not shown");
		rejectFirst(new Error("stale connection failure"));
		await firstClick;
		expect(message.textContent).toBe(
			"Use Open authorization page to continue.",
		);
		test.setAuthorizationUrl(null);
		test.tab.refreshStatus();
		expect(message.textContent).toBe("");
	});

	it("starts authorization from the shared action without a Connect button", async () => {
		const test = createTab();
		test.setAuthorizationUrl(null);
		vi.mocked(test.session.connect).mockImplementationOnce(async () => {
			test.setAuthorizationUrl("https://auth.test/reconnect");
			return "https://auth.test/reconnect";
		});
		await (
			test.tab as unknown as {
				/** Invokes the public shared connection action without a button. */
				startConnection(): Promise<void>;
			}
		).startConnection();
		expect(test.session.connect).toHaveBeenCalledOnce();
		expect(authorizationLinks()).toHaveLength(1);
		expect(texts()).toContain("Use Open authorization page to continue.");
	});

	it("ignores a pending result after the device session changes", async () => {
		const test = createTab();
		test.setAuthorizationUrl(null);
		let resolveConnect!: (url: string) => void;
		vi.mocked(test.session.connect).mockReturnValueOnce(
			new Promise<string>((resolve) => {
				resolveConnect = resolve;
			}),
		);
		const click = host.controls[3]?.buttons[0]?.onClick?.();
		const replacement = {
			connect: vi.fn().mockResolvedValue("https://auth.test/replacement"),
			getAuthorizationUrl: vi.fn(() => "https://auth.test/replacement"),
			cancel: vi.fn(),
		} as unknown as DeviceSession;
		test.setSession(replacement);
		resolveConnect("https://auth.test/obsolete");
		await click;
		expect(authorizationLinks()).toHaveLength(0);
		expect(texts()).not.toContain("Could not start device authorization");
	});

	it("shows desktop fallback text and restores the pending control after display", async () => {
		const test = createTab();
		host.isMobile = false;
		await host.controls[3]?.buttons[0]?.onClick?.();
		expect(texts()).toContain(
			"If no browser appears, use Open authorization page.",
		);
		test.tab.display();
		expect(authorizationLinks()).toHaveLength(1);
		expect(JSON.stringify(test.settings)).not.toContain("auth.test/consent");
	});

	it("shows fixed safe text and restores Connect after preparation fails", async () => {
		const test = createTab();
		vi.mocked(test.session.connect).mockRejectedValueOnce(
			new Error("provider body with secret"),
		);
		const connect = host.controls[3]?.buttons[0];
		await connect?.onClick?.();
		expect(connect?.disabled).toBe(false);
		expect(texts()).toContain("Could not start device authorization");
		expect(texts().join(" ")).not.toContain("provider body");
	});

	it("saves an edited device name and restores the prior value on failure", async () => {
		const test = createTab();
		const row = host.controls[1];
		const input = row?.text;
		const edit = row?.buttons[0];
		if (!input?.blur || !edit?.onClick)
			throw new Error("Device name controls were not attached");
		await edit.onClick();
		expect(input.disabled).toBe(false);
		expect(input.focused).toBe(1);
		input.value = "  oab-8.8\u0000 dev/1  ";
		await input.blur();
		expect(test.deviceNameUpdates).toEqual(["oab-8.8 dev-1"]);
		expect(test.settings.deviceName).toBe("oab-8.8 dev-1");
		expect(input.value).toBe("oab-8.8 dev-1");
		expect(input.disabled).toBe(true);
		test.setRejectDeviceNameUpdate(true);
		await edit.onClick();
		input.value = "failed device name";
		await input.blur();
		expect(input.value).toBe("oab-8.8 dev-1");
		expect(input.disabled).toBe(true);
		expect(test.deviceNameUpdates).toEqual([
			"oab-8.8 dev-1",
			"failed device name",
		]);
	});

	it("saves a changed server origin and restores the prior value on failure", async () => {
		const test = createTab();
		const input = host.controls[0]?.text;
		if (!input?.blur)
			throw new Error("Server URL blur handler was not attached");
		input.value = "  https://next-service.test/v1/  ";
		await input.blur();
		expect(test.updates).toEqual(["https://next-service.test"]);
		expect(test.settings.serverUrl).toBe("https://next-service.test");
		expect(input.value).toBe("https://next-service.test/v1");
		input.value = "https://next-service.test/v1";
		await input.blur();
		expect(test.updates).toEqual(["https://next-service.test"]);
		test.setRejectUpdate(true);
		input.value = "https://failed-service.test";
		await input.blur();
		expect(input.value).toBe("https://next-service.test/v1");
		expect(test.updates).toEqual([
			"https://next-service.test",
			"https://failed-service.test",
		]);
	});

	it("names the tab and keeps each row description and the server placeholder", () => {
		createTab();
		expect(root().querySelector("h2")?.textContent).toBe("Vaultwire");
		const described = Object.fromEntries(
			host.controls.map((row) => [row.name, row.description]),
		);
		expect(described).toMatchObject({
			"Server URL":
				"HTTPS service URL that ends with /v1. Vaultwire saves the origin and adds /v1 to each request.",
			"Device name":
				"Name of this device in the owner console and in conflict copies. Vaultwire computes it once on this device.",
			"Coexistence mode":
				"Require confirmation before local deletes and renames.",
			"Device connection":
				"Connect this Obsidian device with browser authorization.",
			"Sync settings categories":
				"Every device must opt in. Reload Obsidian after settings sync changes.",
			Appearance:
				"Sync this category only while Sync settings categories is on.",
			Core: "Sync this category only while Sync settings categories is on.",
			"Community plugins":
				"Sync this category only while Sync settings categories is on.",
		});
		expect(host.controls[0]?.text?.placeholder).toMatch(
			/^https:\/\/[a-z0-9.-]+\/v1$/,
		);
	});

	it("saves each category switch by its own key and restores it after a failed save", async () => {
		const test = createTab();
		const cases = [
			["Appearance", "appearance"],
			["Core", "core"],
			["Community plugins", "communityPlugins"],
		] as const;
		for (const [name, key] of cases) {
			const toggle = host.controls.find((row) => row.name === name)?.toggles[0];
			if (!toggle?.onChange) throw new Error(`${name} has no change handler`);
			await toggle.onChange(false);
			expect(test.settings.settingsSync[key], name).toBe(false);
			expect(test.settingsPolicyUpdates.at(-1)?.[key], name).toBe(false);
			test.setRejectSettingsPolicyUpdate(true);
			toggle.value = true;
			await toggle.onChange(true);
			expect(toggle.value, name).toBe(false);
			expect(test.settings.settingsSync[key], name).toBe(false);
			test.setRejectSettingsPolicyUpdate(false);
		}
		expect(test.settings.settingsSync.enabled).toBe(false);
	});

	it("enables the category switches after the master turns on", async () => {
		createTab();
		const master = host.controls.find(
			(row) => row.name === "Sync settings categories",
		);
		await master?.toggles[0]?.onChange?.(true);
		for (const name of ["Appearance", "Core", "Community plugins"])
			expect(
				host.controls.find((row) => row.name === name)?.toggles[0],
				name,
			).toMatchObject({ value: true, disabled: false });
		expect(
			host.controls.find((row) => row.name === "Sync settings categories")
				?.toggles[0]?.value,
		).toBe(true);
	});

	it("disables Connect only while its own request runs and never Cancel", async () => {
		const test = createTab();
		test.setAuthorizationUrl(null);
		let resolveConnect!: (url: string) => void;
		vi.mocked(test.session.connect).mockReturnValueOnce(
			new Promise<string>((resolve) => {
				resolveConnect = resolve;
			}),
		);
		const [connect, cancel] = host.controls[3]?.buttons ?? [];
		expect(connect?.disabled).toBe(false);
		expect(cancel?.disabled).toBe(false);
		const click = connect?.onClick?.();
		expect(connect?.disabled).toBe(true);
		expect(cancel?.disabled).toBe(false);
		resolveConnect("https://auth.test/consent");
		await click;
		expect(connect?.disabled).toBe(false);
	});
});
