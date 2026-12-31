import { PLUGIN_SCOPE, THEMES } from "@vaultwire/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAttentionKey } from "../src/sync/attention";
import { DeviceJournal } from "../src/sync/device-journal";
import { projectSyncStatus } from "../src/sync/sync-status";
import {
	countFakeDocumentListeners,
	type FakeElement,
	fakeDocument,
	resetFakeDocument,
	setFakeDocumentHidden,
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

/** Captured dropdown options, value and change handler used by the settings control mock. */
interface CapturedDropdown {
	options: Array<[value: string, label: string]>;
	value: string;
	onChange: ((value: string) => Promise<void>) | null;
}

/** Captured settings row and the controls rendered for its owner decision. */
interface CapturedSetting {
	name: string;
	description: string;
	text: CapturedText | null;
	buttons: CapturedButton[];
	toggles: CapturedToggle[];
	dropdown: CapturedDropdown | null;
	/** Element that the production code gave to the Setting constructor. */
	container: FakeElement;
}

const host = vi.hoisted(() => ({
	controls: [] as CapturedSetting[],
	root: null as FakeElement | null,
	isMobile: true,
	/** Language code that the Obsidian mock reports. */
	language: "en",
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
		/** Reports the test-selected application language. */
		getLanguage: () => host.language,
		PluginSettingTab: class {
			containerEl: HTMLElement;

			/** Creates the tab container. Its `empty` also forgets the captured rows. */
			constructor(readonly app: unknown) {
				const container = new dom.FakeElement("div");
				const empty = container.empty.bind(container);
				container.empty = () => {
					host.controls.splice(0);
					empty();
				};
				host.root = container;
				this.containerEl = container as unknown as HTMLElement;
			}

			/** Removes the tab content, as Obsidian does when the owner leaves the tab. */
			hide(): void {
				(this.containerEl as unknown as FakeElement).empty();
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
					dropdown: null,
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

			/** Captures dropdown options, the selected value and the change handler. */
			addDropdown(callback: (dropdown: CapturedDropdownControl) => void): this {
				const captured: CapturedDropdown = {
					options: [],
					value: "",
					onChange: null,
				};
				const control: CapturedDropdownControl = {
					addOption: (value, label) => {
						captured.options.push([value, label]);
						return control;
					},
					setValue: (value) => {
						captured.value = value;
						return control;
					},
					onChange: (handler) => {
						captured.onChange = handler;
						return control;
					},
				};
				callback(control);
				this.row.dropdown = captured;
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

/** Dropdown methods exposed by the mock control to the production settings tab. */
interface CapturedDropdownControl {
	/** Adds one option in display order. */
	addOption(value: string, label: string): CapturedDropdownControl;
	/** Sets the synthetic selected value. A real dropdown sends no change event for it. */
	setValue(value: string): CapturedDropdownControl;
	/** Stores the callback for a user selection. */
	onChange(handler: (value: string) => Promise<void>): CapturedDropdownControl;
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

import type { SyncStatusActions } from "@plugin/status-panel";
import type { SyncStatusProjection } from "@plugin/sync/sync-status";
import { SCOPE_CLASS } from "@plugin/ui/dom";
import type { App, Plugin } from "obsidian";
import type {
	DeviceSession,
	DeviceSessionStatus,
} from "../src/auth/device-session";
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
function createTab(
	options: {
		/** Language code that Obsidian reports. Default English. */
		language?: string;
		/** Vault local storage content, by key. */
		localStorage?: Map<string, unknown>;
		/** Makes each local storage write fail. */
		rejectLocalStorage?: boolean;
		/** Gives the tab a sync projection and actions, as the plugin does. */
		projection?: () => SyncStatusProjection | null;
		/** False removes the credential storage warning. */
		credentialWarning?: boolean;
		/** Saved value of the settings master switch. */
		master?: boolean;
		/**
		 * Manifest object of the plugin, as Obsidian gives it. Absent leaves the plugin without
		 * a manifest, as a small harness does.
		 */
		manifest?: unknown;
	} = {},
) {
	vi.stubGlobal("document", fakeDocument);
	// The tab starts its clock through `window`, as Obsidian code does.
	vi.stubGlobal("window", {
		setInterval: (callback: () => void, delay: number) =>
			setInterval(callback, delay),
		clearInterval: (id: number) => clearInterval(id),
	});
	const registerInterval = vi.fn((id: number) => id);
	host.controls.splice(0);
	host.root = null;
	host.isMobile = true;
	host.language = options.language ?? "en";
	const localStorage = options.localStorage ?? new Map<string, unknown>();
	const app = {
		loadLocalStorage: (key: string) => localStorage.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => {
			if (options.rejectLocalStorage)
				throw new Error("synthetic local storage failure");
			if (value === null) localStorage.delete(key);
			else localStorage.set(key, value);
		},
	} as unknown as App;
	const syncActions = {
		syncNow: vi.fn(),
		pause: vi.fn(),
		resume: vi.fn(),
		reconnect: vi.fn(),
		openPath: vi.fn(),
		unsupportedFiles: vi.fn(() => ["media/large.mov"]),
		excludedFiles: vi.fn(() => []),
		confirmCoexistence: vi.fn(),
		keepServerState: vi.fn(),
		dismissAttention: vi.fn(),
		dismissInformationalAttention: vi.fn(),
	} satisfies SyncStatusActions;
	const settings: VaultwireSettings = {
		serverUrl: "https://service.test",
		deviceName: "Studio Mac",
		coexistenceMode: false,
		settingsSync: {
			enabled: options.master ?? false,
			appearance: true,
			core: true,
			communityPlugins: true,
		},
	};
	let status: DeviceSessionStatus = "connected";
	let authorizationUrl: string | null = "https://auth.test/consent";
	let session = {
		connect: vi.fn().mockResolvedValue("https://auth.test/consent"),
		getAuthorizationUrl: vi.fn(() => authorizationUrl),
		cancel: vi.fn(() => {
			authorizationUrl = null;
		}),
	} as unknown as DeviceSession;
	const credentials = {
		warning:
			options.credentialWarning === false
				? null
				: "Tokens stored unencrypted on this device",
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
		app,
		{
			registerInterval,
			...("manifest" in options ? { manifest: options.manifest } : {}),
		} as unknown as Plugin,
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
		options.projection,
		options.projection ? syncActions : undefined,
		async (policy) => {
			settingsPolicyUpdates.push({ ...policy });
			if (rejectSettingsPolicyUpdate)
				throw new Error("synthetic settings policy save failure");
		},
	);
	tab.display();
	return {
		tab,
		registerInterval,
		settings,
		localStorage,
		syncActions,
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
		setStatus: (value: DeviceSessionStatus) => {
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
		const toggle = row?.toggles[0];
		if (!toggle?.onChange) throw new Error("Coexistence has no change handler");
		// A real switch shows the new value before its change handler runs.
		toggle.value = true;
		await toggle.onChange(true);
		expect(toggle.value).toBe(false);
		expect(test.settings.coexistenceMode).toBe(false);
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
			"Theme",
		]);
		expect(host.controls[3]?.buttons.map((button) => button.label)).toEqual([
			"Connect",
			"Cancel",
		]);
		expect(texts()).toContain("Status: connected");
		expect(texts()).toContain("Tokens stored unencrypted on this device");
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
		const test = createTab();
		const master = host.controls.find(
			(row) => row.name === "Sync settings categories",
		);
		const toggle = master?.toggles[0];
		if (!toggle?.onChange) throw new Error("The master has no change handler");
		// A real switch shows the new value before its change handler runs.
		toggle.value = true;
		await toggle.onChange(true);
		expect(test.settings.settingsSync.enabled).toBe(true);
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

/** Builds a sync projection with the fields that the hero and the detail panel read. */
function makeProjection(
	overrides: Partial<SyncStatusProjection> = {},
): SyncStatusProjection {
	return {
		state: "pending",
		attention: [],
		coexistenceConfirmations: [],
		coexistenceEnabled: false,
		unavailablePaths: [],
		pendingPaths: [],
		capacity: "unknown",
		storageFailure: false,
		storageFailureStage: null,
		deleteResponseDiagnostic: null,
		failure: null,
		lastFailureAt: null,
		lastSuccessAt: null,
		counts: null,
		capacityWarnings: [],
		...overrides,
	};
}

/** The three section tabs, in order. */
function sectionTabs(): FakeElement[] {
	return root().querySelectorAll('[role="tab"]');
}

/** The panel that one tab controls. Throws when the tab names no attached panel. */
function panelOf(tab: FakeElement | undefined): FakeElement {
	const panel = root().querySelector(
		`[id="${tab?.getAttribute("aria-controls")}"]`,
	);
	if (!panel) throw new Error("The tab controls no panel");
	return panel;
}

/** Name of the selected section tab. */
function selectedTab(): string | undefined {
	return sectionTabs().find(
		(tab) => tab.getAttribute("aria-selected") === "true",
	)?.textContent;
}

describe("VaultwireSettingTab layout", () => {
	it("puts every element under one scope root with the design system class", () => {
		createTab();
		expect(root().children).toHaveLength(1);
		const scope = root().children[0];
		expect(scope?.className).toBe(SCOPE_CLASS);
		expect(`.${SCOPE_CLASS}`).toBe(PLUGIN_SCOPE);
		expect(scope?.hasAttribute("data-vw-theme")).toBe(false);
		for (const row of host.controls)
			expect(row.container.isWithin(scope as FakeElement), row.name).toBe(true);
	});

	it("groups the rows in three keyboard tabs and keeps their order", () => {
		createTab();
		const tabs = sectionTabs();
		expect(tabs.map((tab) => tab.textContent)).toEqual([
			"Connection",
			"Sync",
			"Categories",
		]);
		const list = root().querySelector('[role="tablist"]');
		expect(list?.getAttribute("aria-label")).toBe(
			"Vaultwire settings sections",
		);
		expect(tabs.every((tab) => tab.isWithin(list as FakeElement))).toBe(true);
		for (const tab of tabs) {
			expect(tab.tagName).toBe("button");
			expect(tab.type).toBe("button");
			const panel = panelOf(tab);
			expect(panel.getAttribute("role")).toBe("tabpanel");
			expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
		}
		/** Names of the rows that the production code put in the panel of one tab. */
		const rowsOf = (tab: FakeElement | undefined) =>
			host.controls
				.filter((row) => row.container === panelOf(tab))
				.map((row) => row.name);
		expect(rowsOf(tabs[0])).toEqual([
			"Server URL",
			"Device name",
			"Device connection",
			"Theme",
		]);
		expect(rowsOf(tabs[1])).toEqual(["Coexistence mode"]);
		expect(rowsOf(tabs[2])).toEqual([
			"Sync settings categories",
			"Appearance",
			"Core",
			"Community plugins",
		]);
		expect(selectedTab()).toBe("Connection");
		expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
		expect(tabs.map((tab) => panelOf(tab).hidden)).toEqual([false, true, true]);
	});

	it("moves between the tabs with a click and with the arrow, Home and End keys", () => {
		createTab();
		const [connection, sync, categories] = sectionTabs();
		sync?.click();
		expect(selectedTab()).toBe("Sync");
		expect(panelOf(sync).hidden).toBe(false);
		expect(panelOf(connection).hidden).toBe(true);
		expect(sync?.dispatch("keydown", { key: "ArrowRight" })).toBe(false);
		expect(selectedTab()).toBe("Categories");
		expect(fakeDocument.activeElement).toBe(categories);
		categories?.dispatch("keydown", { key: "ArrowRight" });
		expect(selectedTab()).toBe("Connection");
		expect(fakeDocument.activeElement).toBe(connection);
		connection?.dispatch("keydown", { key: "ArrowLeft" });
		expect(selectedTab()).toBe("Categories");
		categories?.dispatch("keydown", { key: "Home" });
		expect(selectedTab()).toBe("Connection");
		connection?.dispatch("keydown", { key: "End" });
		expect(selectedTab()).toBe("Categories");
		expect(sectionTabs().map((tab) => tab.tabIndex)).toEqual([-1, -1, 0]);
		expect(categories?.dispatch("keydown", { key: "a" })).toBe(true);
		expect(selectedTab()).toBe("Categories");
	});

	it("keeps the selected tab after a status refresh and after a full render", async () => {
		const test = createTab();
		sectionTabs()[2]?.click();
		test.tab.refreshStatus();
		expect(selectedTab()).toBe("Categories");
		test.tab.display();
		expect(selectedTab()).toBe("Categories");
		expect(panelOf(sectionTabs()[2]).hidden).toBe(false);
	});

	it("changes the category switches in place when the master changes, so the focus stays", async () => {
		const test = createTab({ master: false });
		sectionTabs()[2]?.click();
		const rows = [...host.controls];
		const scope = root().children[0];
		/** Disabled state of the three category switches, in row order. */
		const categories = () =>
			["Appearance", "Core", "Community plugins"].map(
				(name) =>
					host.controls.find((row) => row.name === name)?.toggles[0]?.disabled,
			);
		expect(categories()).toEqual([true, true, true]);
		const master = host.controls.find(
			(row) => row.name === "Sync settings categories",
		)?.toggles[0];
		const tab = sectionTabs()[2];
		tab?.focus();
		await master?.onChange?.(true);
		expect(categories()).toEqual([false, false, false]);
		expect(host.controls).toEqual(rows);
		expect(host.controls.every((row, index) => row === rows[index])).toBe(true);
		expect(root().children[0]).toBe(scope);
		expect(fakeDocument.activeElement).toBe(tab);
		expect(tab?.isWithin(root())).toBe(true);
		await master?.onChange?.(false);
		expect(categories()).toEqual([true, true, true]);
		test.setRejectSettingsPolicyUpdate(true);
		await master?.onChange?.(true);
		expect(categories()).toEqual([true, true, true]);
	});

	it("shows the credential warning in every section and only when storage is not encrypted", () => {
		createTab();
		for (const tab of sectionTabs()) {
			tab.click();
			expect(texts(), tab.textContent).toContain(
				"Tokens stored unencrypted on this device",
			);
		}
		createTab({ credentialWarning: false });
		expect(texts()).not.toContain("Tokens stored unencrypted on this device");
	});

	it("shows the Connection section when authorization starts from another section", async () => {
		const test = createTab();
		test.setAuthorizationUrl(null);
		vi.mocked(test.session.connect).mockImplementationOnce(async () => {
			test.setAuthorizationUrl("https://auth.test/reconnect");
			return "https://auth.test/reconnect";
		});
		sectionTabs()[1]?.click();
		await test.tab.startConnection();
		expect(selectedTab()).toBe("Connection");
		expect(authorizationLinks()[0]?.isVisible()).toBe(true);
		expect(texts()).toContain("Use Open authorization page to continue.");
	});

	it("announces the connection message politely and marks a failure", async () => {
		const test = createTab();
		const message = root().querySelector(".vw-status-message");
		expect(message?.getAttribute("role")).toBe("status");
		expect(message?.getAttribute("aria-live")).toBe("polite");
		expect(message?.textContent).toBe(
			"Use Open authorization page to continue.",
		);
		expect(message?.classList.contains("is-error")).toBe(false);
		vi.mocked(test.session.connect).mockRejectedValueOnce(new Error("secret"));
		await host.controls[3]?.buttons[0]?.onClick?.();
		expect(message?.textContent).toBe("Could not start device authorization");
		expect(message?.classList.contains("is-error")).toBe(true);
	});
});

describe("VaultwireSettingTab version", () => {
	/** The version element of the current tab, or null. */
	const versionElement = () => root().querySelector(".vw-version");

	it("shows the manifest version at the end of the title line, outside the status hero", () => {
		createTab({
			manifest: { version: "1.8.1" },
			projection: () => makeProjection(),
		});
		const title = root().querySelector("h2.vw-plug-title");
		const version = versionElement();
		expect(title?.textContent).toBe("Vaultwire");
		expect(title?.parent?.className).toBe("vw-plug-head");
		expect(title?.parent?.children).toEqual([title, version]);
		expect(version?.tagName).toBe("span");
		// The eye gets the short form. A screen reader gets the full name in its place.
		const [visible, named] = version?.children ?? [];
		expect(version?.children).toHaveLength(2);
		expect(visible?.textContent).toBe("v1.8.1");
		expect(visible?.getAttribute("aria-hidden")).toBe("true");
		expect(named?.textContent).toBe("Version 1.8.1");
		expect(named?.className).toBe("vw-sr");
		// Plain text: no control, no badge and no place in the Tab key order.
		expect(version?.hasAttribute("role")).toBe(false);
		expect(version?.hasAttribute("tabindex")).toBe(false);
		expect(version?.className).toBe("vw-version");
		const hero = root().querySelector(".vw-hero");
		expect(hero?.hidden).toBe(false);
		expect(version?.isWithin(hero as FakeElement)).toBe(false);
	});

	it("names the version in the Obsidian language", () => {
		createTab({ language: "es", manifest: { version: "1.8.1" } });
		const [visible, named] = versionElement()?.children ?? [];
		expect(visible?.textContent).toBe("v1.8.1");
		expect(named?.textContent).toBe("Versión 1.8.1");
	});

	it("shows the version again after a full render", () => {
		const test = createTab({ manifest: { version: "2.0.0" } });
		test.tab.display();
		expect(root().querySelectorAll(".vw-version")).toHaveLength(1);
		expect(versionElement()?.children[0]?.textContent).toBe("v2.0.0");
	});

	it("shows nothing when the manifest gives no version", () => {
		const manifests: unknown[] = [
			undefined,
			null,
			{},
			{ version: undefined },
			{ version: "" },
			{ version: "   " },
			{ version: 3 },
		];
		for (const manifest of manifests) {
			createTab({ manifest });
			expect(versionElement(), JSON.stringify(manifest)).toBeNull();
			expect(root().querySelector("h2.vw-plug-title")?.textContent).toBe(
				"Vaultwire",
			);
			expect(texts().join(" ")).not.toMatch(/undefined|null|\bv\b/);
		}
		// A plugin object without a manifest, as the other tests of this file use.
		createTab();
		expect(versionElement()).toBeNull();
	});
});

describe("VaultwireSettingTab status hero", () => {
	it("hides the hero without a sync projection", () => {
		createTab();
		expect(root().querySelector(".vw-hero")?.hidden).toBe(true);
		createTab({ projection: () => null });
		expect(root().querySelector(".vw-hero")?.hidden).toBe(true);
	});

	it("shows the state, the device name and the sync actions above the tabs", () => {
		const test = createTab({ projection: () => makeProjection() });
		const hero = root().querySelector(".vw-hero");
		const list = root().querySelector('[role="tablist"]');
		const order = root().descendants();
		expect(hero?.hidden).toBe(false);
		expect(order.indexOf(hero as FakeElement)).toBeLessThan(
			order.indexOf(list as FakeElement),
		);
		expect(hero?.getAttribute("data-state")).toBe("pending");
		expect(hero?.querySelector("h3")?.textContent).toBe("Changes pending");
		expect(hero?.texts()).toContain("Studio Mac");
		expect(
			hero
				?.querySelectorAll("button")
				.map((button) => button.getAttribute("aria-label")),
		).toEqual(["Pause", "Sync now"]);
		for (const tab of sectionTabs()) {
			tab.click();
			expect(hero?.isVisible(), tab.textContent).toBe(true);
		}
		hero?.findButton("Sync now")?.click();
		hero?.findButton("Pause")?.click();
		expect(test.syncActions.syncNow).toHaveBeenCalledOnce();
		expect(test.syncActions.pause).toHaveBeenCalledOnce();
	});

	it("renders the sync details in the Sync section", () => {
		createTab({
			projection: () =>
				makeProjection({
					counts: { live: 4, deleted: 1 },
					capacity: {
						used: 512,
						limit: 2_000_000_000,
						attachmentBytes: 0,
						fileLimit: 10_000,
					},
					state: "settled",
				}),
		});
		const sync = sectionTabs()[1];
		const panel = panelOf(sync);
		const details = root().querySelector(".vaultwire-sync-status");
		expect(details?.isWithin(panel)).toBe(true);
		expect(details?.isVisible()).toBe(false);
		sync?.click();
		expect(details?.isVisible()).toBe(true);
		expect(texts()).toContain("4 of 10,000");
		expect(texts()).toContain("less than 0.1 MB of 2 GB");
		expect(panel.findButton("Sync now")).toBeNull();
	});

	it("updates the last sync time while the tab is open and stops when it closes", () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date("2026-11-09T12:00:10.000Z"));
			const test = createTab({
				projection: () =>
					makeProjection({ lastSuccessAt: "2026-11-09T12:00:00.000Z" }),
			});
			/** Relative text of the last successful sync. */
			const shown = () => root().querySelector("time")?.textContent;
			const element = root().querySelector("time");
			expect(shown()).toBe("now");
			vi.advanceTimersByTime(3 * 60_000);
			expect(shown()).toBe("3 minutes ago");
			// The clock changes the text in place. It does not render the panel again.
			expect(root().querySelector("time")).toBe(element);
			// A second full render keeps one clock and one listener, not two.
			test.tab.display();
			expect(vi.getTimerCount()).toBe(1);
			expect(countFakeDocumentListeners("visibilitychange")).toBe(1);
			// Obsidian gets each timer, so a plugin unload clears it.
			expect(test.registerInterval).toHaveBeenCalledTimes(2);
			test.tab.hide();
			expect(vi.getTimerCount()).toBe(0);
			expect(countFakeDocumentListeners("visibilitychange")).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("skips the clock while the document is hidden and refreshes once when it shows", () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date("2026-11-09T12:00:10.000Z"));
			createTab({
				projection: () =>
					makeProjection({ lastSuccessAt: "2026-11-09T12:00:00.000Z" }),
			});
			/** Relative text of the last successful sync. */
			const shown = () => root().querySelector("time")?.textContent;
			setFakeDocumentHidden(true);
			vi.advanceTimersByTime(3 * 60_000);
			expect(shown()).toBe("now");
			// The return to the page does not wait for the next tick.
			setFakeDocumentHidden(false);
			expect(shown()).toBe("3 minutes ago");
			vi.advanceTimersByTime(60_000);
			expect(shown()).toBe("4 minutes ago");
		} finally {
			vi.useRealTimers();
		}
	});

	it("stops the clock at a plugin unload and when the tab left the page", () => {
		vi.useFakeTimers();
		try {
			/** Gives a projection with one sync time, so the tab has a clock. */
			const projection = () =>
				makeProjection({ lastSuccessAt: "2026-11-09T12:00:00.000Z" });
			// The plugin stops the clock when it unloads.
			const unloaded = createTab({ projection });
			expect(vi.getTimerCount()).toBe(1);
			unloaded.tab.stopClock();
			expect(vi.getTimerCount()).toBe(0);
			expect(countFakeDocumentListeners("visibilitychange")).toBe(0);
			unloaded.tab.stopClock();

			// A tab that left the page without a hide call stops at its next tick.
			createTab({ projection });
			expect(vi.getTimerCount()).toBe(1);
			root().isConnected = false;
			vi.advanceTimersByTime(15_000);
			expect(vi.getTimerCount()).toBe(0);
			expect(countFakeDocumentListeners("visibilitychange")).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("starts no clock without a sync projection", () => {
		vi.useFakeTimers();
		try {
			createTab();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the selected tab, an open file list and the focus after a status refresh", () => {
		let projection = makeProjection();
		const test = createTab({ projection: () => projection });
		sectionTabs()[1]?.click();
		const open = root().findButton("Show unsupported files");
		open?.click();
		expect(texts()).toContain("media/large.mov");
		open?.focus();
		projection = makeProjection({ state: "syncing" });
		test.tab.refreshStatus();
		expect(selectedTab()).toBe("Sync");
		expect(texts()).toContain("media/large.mov");
		const reopened = root().findButton("Show unsupported files");
		expect(reopened?.getAttribute("aria-expanded")).toBe("true");
		expect(fakeDocument.activeElement).toBe(reopened);
		expect(test.syncActions.unsupportedFiles).toHaveBeenCalledOnce();
		expect(
			root().querySelector(".vw-hero")?.querySelector("h3")?.textContent,
		).toBe("Syncing");
	});

	it("moves the focus from Pause to Resume in the hero after a refresh", () => {
		let projection = makeProjection();
		const test = createTab({ projection: () => projection });
		root().findButton("Pause")?.focus();
		projection = makeProjection({ state: "paused" });
		test.tab.refreshStatus();
		const resume = root().findButton("Resume");
		expect(resume).not.toBeNull();
		expect(fakeDocument.activeElement).toBe(resume);
	});

	it("announces the sync state in an exposed polite live region only when it changes", () => {
		let projection = makeProjection();
		const test = createTab({ projection: () => projection });
		const live = root().querySelector('p[role="status"]');
		expect(live?.getAttribute("aria-live")).toBe("polite");
		expect(live?.textContent).toBe("Sync status: Changes pending");
		if (!live) throw new Error("The live region was not rendered");
		// A screen reader reads the region only when the accessibility tree has it.
		expect(live.isVisible()).toBe(true);
		expect(live.hidden).toBe(false);
		expect(live.hasAttribute("aria-hidden")).toBe(false);
		expect(live.className).toBe("vw-sr");
		for (const tab of sectionTabs()) {
			tab.click();
			expect(live.isVisible(), tab.textContent).toBe(true);
		}
		live.textContent = "written by the test";
		test.tab.refreshStatus();
		expect(live.textContent).toBe("written by the test");
		projection = makeProjection({ state: "settled" });
		test.tab.refreshStatus();
		expect(live.textContent).toBe("Sync status: Up to date");
	});

	it("does not announce the syncing state of a poll or the return from it", () => {
		let projection = makeProjection({ state: "settled" });
		const test = createTab({ projection: () => projection });
		const live = root().querySelector('p[role="status"]');
		if (!live) throw new Error("The live region was not rendered");
		expect(live.textContent).toBe("Sync status: Up to date");
		live.textContent = "written by the test";
		for (let cycle = 0; cycle < 3; cycle += 1) {
			projection = makeProjection({ state: "syncing" });
			test.tab.refreshStatus();
			expect(
				root().querySelector(".vw-hero")?.querySelector("h3")?.textContent,
			).toBe("Syncing");
			projection = makeProjection({ state: "settled" });
			test.tab.refreshStatus();
		}
		expect(live.textContent).toBe("written by the test");
		projection = makeProjection({ state: "syncing" });
		test.tab.refreshStatus();
		projection = makeProjection({ state: "attention" });
		test.tab.refreshStatus();
		expect(live.textContent).toBe("Sync status: Needs attention");
	});

	it("announces syncing and its end after the owner starts a sync", () => {
		let projection = makeProjection({ state: "settled" });
		const test = createTab({ projection: () => projection });
		const live = root().querySelector('p[role="status"]');
		if (!live) throw new Error("The live region was not rendered");
		root().findButton("Sync now")?.click();
		expect(test.syncActions.syncNow).toHaveBeenCalledOnce();
		projection = makeProjection({ state: "syncing" });
		test.tab.refreshStatus();
		expect(live.textContent).toBe("Sync status: Syncing");
		projection = makeProjection({ state: "settled" });
		test.tab.refreshStatus();
		expect(live.textContent).toBe("Sync status: Up to date");
		// The next poll is not an owner action.
		live.textContent = "written by the test";
		projection = makeProjection({ state: "syncing" });
		test.tab.refreshStatus();
		projection = makeProjection({ state: "settled" });
		test.tab.refreshStatus();
		expect(live.textContent).toBe("written by the test");
	});

	it("shows each session status by its own word after a refresh", () => {
		const test = createTab();
		const words: Array<[DeviceSessionStatus, string]> = [
			["disconnected", "Status: disconnected"],
			["connecting", "Status: connecting"],
			["connected", "Status: connected"],
			["reconnect", "Status: reconnect"],
		];
		for (const [status, line] of words) {
			test.setStatus(status);
			test.tab.refreshStatus();
			expect(texts(), status).toContain(line);
			expect(
				texts().filter((text) => text.startsWith("Status: ")),
				status,
			).toEqual([line]);
		}
	});

	it("gives the focus back after a refresh without a page scroll", () => {
		let projection = makeProjection();
		const test = createTab({ projection: () => projection });
		root().findButton("Pause")?.focus();
		projection = makeProjection({ state: "paused" });
		test.tab.refreshStatus();
		const resume = root().findButton("Resume");
		expect(fakeDocument.activeElement).toBe(resume);
		expect(resume?.focusOptions).toEqual({ preventScroll: true });
	});
});

describe("VaultwireSettingTab connect ownership", () => {
	/** Makes a pending `connect` result and gives the function that completes it. */
	function deferConnect(test: ReturnType<typeof createTab>, url: string) {
		let complete!: () => void;
		vi.mocked(test.session.connect).mockReturnValueOnce(
			new Promise<string>((resolve) => {
				complete = () => {
					test.setAuthorizationUrl(url);
					resolve(url);
				};
			}),
		);
		return () => complete();
	}

	it.each([
		["the first request ends first", [0, 1]],
		["the newer request ends first", [1, 0]],
	] as const)(
		"enables Connect again when %s, without a new render",
		async (_name, order) => {
			const test = createTab();
			test.setAuthorizationUrl(null);
			const connect = host.controls[3]?.buttons[0];
			const completions = [
				deferConnect(test, "https://auth.test/first"),
				deferConnect(test, "https://auth.test/second"),
			];
			const first = connect?.onClick?.();
			expect(connect?.disabled).toBe(true);
			// Reconnect from the hero starts a newer action that owns no button.
			const second = test.tab.startConnection();
			const requests = [first, second];
			for (const index of order) {
				completions[index]?.();
				await requests[index];
			}
			expect(connect?.disabled).toBe(false);
			expect(host.controls[3]?.buttons[0]).toBe(connect);
			expect(authorizationLinks().map((link) => link.href)).toEqual([
				"https://auth.test/second",
			]);
		},
	);

	it("enables Connect again when its request fails after a newer action started", async () => {
		const test = createTab();
		test.setAuthorizationUrl(null);
		const connect = host.controls[3]?.buttons[0];
		let fail!: (error: Error) => void;
		vi.mocked(test.session.connect).mockReturnValueOnce(
			new Promise<string>((_resolve, reject) => {
				fail = reject;
			}),
		);
		const first = connect?.onClick?.();
		const second = test.tab.startConnection();
		await second;
		fail(new Error("secret"));
		await first;
		expect(connect?.disabled).toBe(false);
		expect(texts()).not.toContain("Could not start device authorization");
	});
});

describe("VaultwireSettingTab theme", () => {
	it("offers Match Obsidian first and then each theme of the design system", () => {
		createTab();
		const theme = host.controls.find((row) => row.name === "Theme");
		expect(theme?.dropdown?.options).toEqual([
			["match-obsidian", "Match Obsidian"],
			["nox", "Nox"],
			["nova", "Nova"],
			["argus", "Argus"],
			["alba", "Alba"],
			["rose-pine", "Rosé Pine"],
			["rose-pine-dawn", "Rosé Pine Dawn"],
		]);
		expect(theme?.dropdown?.options.slice(1)).toEqual(
			THEMES.map((item) => [item.id, item.label]),
		);
		expect(theme?.dropdown?.value).toBe("match-obsidian");
	});

	it("applies a selected theme at once and stores it for this device only", async () => {
		const test = createTab();
		const scope = root().children[0];
		const dropdown = host.controls.find(
			(row) => row.name === "Theme",
		)?.dropdown;
		await dropdown?.onChange?.("rose-pine");
		expect(scope?.getAttribute("data-vw-theme")).toBe("rose-pine");
		expect([...test.localStorage.entries()]).toEqual([
			["vaultwire:theme:v1", "rose-pine"],
		]);
		expect(JSON.stringify(test.settings)).not.toContain("rose-pine");
		await dropdown?.onChange?.("match-obsidian");
		expect(scope?.hasAttribute("data-vw-theme")).toBe(false);
		expect([...test.localStorage.entries()]).toEqual([]);
	});

	it("restores the stored theme at each render and ignores an unknown value", () => {
		createTab({
			localStorage: new Map<string, unknown>([["vaultwire:theme:v1", "alba"]]),
		});
		expect(root().children[0]?.getAttribute("data-vw-theme")).toBe("alba");
		expect(
			host.controls.find((row) => row.name === "Theme")?.dropdown?.value,
		).toBe("alba");
		for (const stored of ['nox"]{}', "unknown", 7, { id: "nox" }]) {
			createTab({
				localStorage: new Map<string, unknown>([
					["vaultwire:theme:v1", stored],
				]),
			});
			expect(root().children[0]?.hasAttribute("data-vw-theme")).toBe(false);
			expect(
				host.controls.find((row) => row.name === "Theme")?.dropdown?.value,
			).toBe("match-obsidian");
		}
	});

	it("never writes an unregistered theme to the page or to storage", async () => {
		const test = createTab();
		const dropdown = host.controls.find(
			(row) => row.name === "Theme",
		)?.dropdown;
		const scope = root().children[0];
		if (!scope) throw new Error("The scope root was not rendered");
		const written: string[] = [];
		const setAttribute = scope.setAttribute.bind(scope);
		scope.setAttribute = (name: string, value: string) => {
			written.push(`${name}=${value}`);
			setAttribute(name, value);
		};
		await dropdown?.onChange?.('nox"] .other{color:red}');
		expect(written).toEqual([]);
		expect(scope.hasAttribute("data-vw-theme")).toBe(false);
		expect([...test.localStorage.entries()]).toEqual([]);
		await dropdown?.onChange?.("nova");
		expect(written).toEqual(["data-vw-theme=nova"]);
	});

	it("goes back to the saved theme when the device cannot store the selection", async () => {
		createTab({ rejectLocalStorage: true });
		const scope = root().children[0];
		const dropdown = host.controls.find(
			(row) => row.name === "Theme",
		)?.dropdown;
		if (!dropdown?.onChange) throw new Error("Theme has no change handler");
		dropdown.value = "nova";
		await dropdown.onChange("nova");
		expect(scope?.hasAttribute("data-vw-theme")).toBe(false);
		expect(dropdown.value).toBe("match-obsidian");
	});
});

describe("VaultwireSettingTab language", () => {
	it("follows the Obsidian language and keeps the control order", async () => {
		const test = createTab({
			language: "es",
			projection: () => makeProjection(),
		});
		expect(host.controls.map((row) => row.name)).toEqual([
			"URL del servidor",
			"Nombre del dispositivo",
			"Modo de coexistencia",
			"Conexión del dispositivo",
			"Sincronizar categorías de ajustes",
			"Apariencia",
			"Núcleo",
			"Plugins de la comunidad",
			"Tema",
		]);
		expect(sectionTabs().map((tab) => tab.textContent)).toEqual([
			"Conexión",
			"Sincronización",
			"Categorías",
		]);
		expect(host.controls[3]?.buttons.map((button) => button.label)).toEqual([
			"Conectar",
			"Cancelar",
		]);
		expect(host.controls[1]?.buttons[0]?.label).toBe("Editar nombre");
		expect(texts()).toContain("Estado: conectado");
		expect(texts()).toContain(
			"Usa Abrir la página de autorización para continuar.",
		);
		expect(texts()).toContain(
			"Los tokens se guardan sin cifrar en este dispositivo",
		);
		expect(authorizationLinks()[0]?.textContent).toBe(
			"Abrir la página de autorización",
		);
		expect(root().querySelector("h2")?.textContent).toBe("Vaultwire");
		expect(root().findButton("Sincronizar ahora")).not.toBeNull();
		expect(
			host.controls.find((row) => row.name === "Tema")?.dropdown?.options[0],
		).toEqual(["match-obsidian", "Igual que Obsidian"]);
		test.setStatus("disconnected");
		test.tab.refreshStatus();
		expect(texts()).toContain("Estado: desconectado");
	});

	it("tells the page the language of its texts, so a long tab label breaks at a syllable", () => {
		createTab({ language: "es" });
		expect(root().children[0]?.getAttribute("lang")).toBe("es");
		createTab({ language: "pt-BR" });
		expect(root().children[0]?.getAttribute("lang")).toBe("en");
	});

	it("uses English for a language without a catalog", () => {
		for (const language of ["fr", "pt-BR", "", "zh-TW"]) {
			createTab({ language });
			expect(host.controls[0]?.name, language).toBe("Server URL");
			expect(texts(), language).toContain("Status: connected");
		}
	});

	it("reads the language again at each full render", () => {
		const test = createTab({ projection: () => makeProjection() });
		expect(host.controls[0]?.name).toBe("Server URL");
		host.language = "es";
		test.tab.display();
		expect(host.controls[0]?.name).toBe("URL del servidor");
		expect(root().findButton("Sincronizar ahora")).not.toBeNull();
		expect(root().findButton("Sync now")).toBeNull();
	});
});
