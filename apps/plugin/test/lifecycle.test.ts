import { beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "../src/obsidian-api";
import type { PublicationEvent } from "../src/sync/publication";

/** Sync commands captured from the plugin settings composition. */
interface CapturedSyncActions {
	/** Requests one immediate synchronization cycle. */
	syncNow(): void;
	/** Pauses the active controller and disposes the current composition. */
	pause(): void;
	/** Resumes the active controller after composition setup. */
	resume(): void;
	/** Confirms one durable observation and starts its immediate sync cycle. */
	confirmCoexistence(id: string): void;
	/** Dismisses one attention row through the plugin action owner. */
	dismissAttention(key: string): void;
	/** Dismisses approved informational rows through the plugin action owner. */
	dismissInformationalAttention(): void;
}

const host = vi.hoisted(() => ({
	calls: [] as string[],
	notices: [] as string[],
	conflictNotice: null as ((path: string) => void) | null,
	protocolAction: "",
	protocolHandler: null as
		| ((params: Record<string, string | "true">) => void)
		| null,
	openActionHandler: null as
		| ((params: Record<string, string | "true">) => void)
		| null,
	layoutReady: null as (() => void) | null,
	openedFiles: [] as string[],
	settingsTab: null as unknown,
	statusRefreshes: 0,
	settingsData: null as unknown,
	localSettings: null as unknown,
	/** Device-local name record stored under the device-name key. */
	deviceNameRecord: null as unknown,
	/** Error message thrown by the next device-name record writes, when set. */
	failDeviceNameSave: null as string | null,
	/** Obsidian Sync device name exposed through the internal plugin path. */
	syncDeviceName: "Lifecycle desktop",
	credentialReads: 0,
	credentialValue: null as unknown,
	connectAction: null as (() => Promise<void>) | null,
	files: new Map<string, string>(),
	/** Simulates Obsidian's active per-vault configuration root. */
	configDir: ".obsidian",
	pathLookups: [] as string[],
	syncApply: null as (() => void) | null,
	directories: new Set<string>([
		".obsidian/plugins",
		".obsidian/plugins/vaultwire",
	]),
	localSettingsSave: null as ((value: unknown) => Promise<void>) | null,
	serverUrlChange: null as ((url: string) => Promise<void>) | null,
	deviceNameChange: null as ((name: string) => Promise<void>) | null,
	settingsSyncPolicyChange: null as
		| ((policy: {
				enabled: boolean;
				appearance: boolean;
				core: boolean;
				communityPlugins: boolean;
		  }) => Promise<void>)
		| null,
	syncActions: null as CapturedSyncActions | null,
	/** Memory panel opener passed to the settings tab. */
	openMemoryPanel: null as (() => void) | null,
	/** View types and factories registered by the plugin. */
	views: new Map<string, (leaf: unknown) => unknown>(),
	/** Commands registered by the plugin, by ID. */
	commands: new Map<string, { name: string; callback: () => void }>(),
	/** View states set on workspace leaves. */
	viewStates: [] as unknown[],
	/** Count of every local storage write, credential and journal keys included. */
	localStorageWrites: 0,
	/** Answers host requests in owner console tests. Without it, a request throws. */
	requestUrl: null as
		| ((request: { url: string; method?: string; body?: string }) => {
				status: number;
				json?: unknown;
				text?: string;
		  })
		| null,
	saveDataAction: null as ((data: unknown) => Promise<void>) | null,
	state: null as unknown,
	payloads: new Map<string, Uint8Array>(),
	unavailablePaths: new Set<string>(),
	failSave: false,
	failLocalSave: false,
	failSettingsSave: false,
	loadState: null as (() => unknown) | null,
	vaultListeners: [] as Array<{
		event: string;
		callback: (...args: unknown[]) => void;
	}>,
	compositionNames: [] as string[],
	compositionDisposals: [] as string[],
	publicationEvents: [] as PublicationEvent[],
	publicationStages: [] as string[],
	syncCycles: 0,
	/** Controlled application failure emitted by the real plugin cycle boundary. */
	cycleFailure: null as Error | null,
	cycleGate: null as {
		/** Signals that the controlled synchronization phase reached its wait. */
		started(): void;
		wait: Promise<void>;
	} | null,
}));

vi.mock("obsidian", () => ({
	Platform: {
		/** Reports the test-selected mobile host without modeling native behavior. */
		get isMobile() {
			return host.calls.includes("mobile-platform");
		},
	},
	Notice: class {
		/** Captures the exact visible message for the host wiring test. */
		constructor(message: string) {
			host.notices.push(message);
		}
	},
	TFile: class {},
	ItemView: class {},
	Modal: class {},
	PluginSettingTab: class {},
	Setting: class {},
	requestUrl: (request: { url: string; method?: string; body?: string }) => {
		if (!host.requestUrl)
			throw new Error("requestUrl should not run in lifecycle tests");
		const response = host.requestUrl(request);
		return Promise.resolve({
			status: response.status,
			headers: {},
			json: response.json,
			text: response.text ?? JSON.stringify(response.json ?? null),
		});
	},
	Plugin: class {
		loadData = async () => host.settingsData;
		/** Captures the route and callback registered by the plugin lifecycle. */
		registerObsidianProtocolHandler = (
			action: string,
			handler: (params: Record<string, string | "true">) => void,
		) => {
			host.protocolAction = action;
			if (action === "vaultwire/callback") host.protocolHandler = handler;
			if (action === "vaultwire/open") host.openActionHandler = handler;
		};
		/** Captures the settings tab registered by plugin composition. */
		addSettingTab = (tab: unknown) => {
			host.settingsTab = tab;
		};
		/** Captures each registered view factory by view type. */
		registerView = (type: string, factory: (leaf: unknown) => unknown) => {
			host.views.set(type, factory);
		};
		/** Captures each registered command by ID. */
		addCommand = (command: {
			id: string;
			name: string;
			callback: () => void;
		}) => {
			host.commands.set(command.id, command);
		};
		app = {
			workspace: {
				onLayoutReady: (callback: () => void) => {
					host.layoutReady = callback;
				},
				getLeaf: () => ({
					openFile: async (file: { path: string }) => {
						host.openedFiles.push(file.path);
					},
				}),
				getLeavesOfType: () => [],
				getRightLeaf: () => ({
					setViewState: async (state: unknown) => {
						host.viewStates.push(state);
					},
				}),
				revealLeaf: async () => undefined,
			},
			vault: {
				/** Exposes the test-selected active Obsidian configuration root. */
				get configDir() {
					return host.configDir;
				},
				getAbstractFileByPath: (path: string) => {
					host.pathLookups.push(path);
					return host.files.has(path)
						? Object.assign(new TFile(), { path })
						: null;
				},
				create: (..._args: unknown[]) => host.calls.push("vault.create"),
				modify: (..._args: unknown[]) => host.calls.push("vault.modify"),
				delete: (..._args: unknown[]) => host.calls.push("vault.delete"),
				getFiles: () => [],
				on: (event: string, callback: (...args: unknown[]) => void) => {
					const listener = { event, callback };
					host.vaultListeners.push(listener);
					return listener;
				},
				offref: (reference: unknown) => {
					const index = host.vaultListeners.indexOf(
						reference as (typeof host.vaultListeners)[number],
					);
					if (index >= 0) host.vaultListeners.splice(index, 1);
				},
				adapter: {
					exists: async (path: string) =>
						host.files.has(path) ||
						host.payloads.has(path) ||
						host.directories.has(path),
					read: async (path: string) => {
						const value = host.files.get(path);
						if (value === undefined) throw new Error(`Missing ${path}`);
						return value;
					},
					write: async (path: string, value: string) => {
						host.files.set(path, value);
					},
					mkdir: async (path: string) => {
						host.directories.add(path);
					},
					remove: async (path: string) => {
						host.files.delete(path);
					},
					rmdir: async (path: string) => {
						host.directories.delete(path);
					},
					rename: async (from: string, to: string) => {
						const value = host.files.get(from);
						if (value === undefined) throw new Error(`Missing ${from}`);
						host.files.set(to, value);
						host.files.delete(from);
					},
					stat: async (path: string) =>
						host.unavailablePaths.has(path)
							? { type: "file", mtime: 0, size: 0 }
							: null,
					readBinary: async (path: string) => {
						const bytes = host.payloads.get(path);
						return bytes ? bytes.slice().buffer : new ArrayBuffer(0);
					},
					writeBinary: async (path: string, value: ArrayBuffer) => {
						host.payloads.set(path, new Uint8Array(value).slice());
					},
				},
			},
			internalPlugins: {
				plugins: {
					sync: {
						instance: {
							/** Reports the test-selected Obsidian Sync device name. */
							get deviceName() {
								return host.syncDeviceName;
							},
						},
					},
				},
			},
			loadLocalStorage: (key: string) => {
				if (key.includes(":device-name:")) return host.deviceNameRecord;
				if (key.includes(":credential:")) {
					host.credentialReads += 1;
					return host.credentialValue;
				}
				if (key.includes(":settings-sync:")) return host.localSettings;
				host.calls.push("loadLocalStorage");
				return host.loadState ? host.loadState() : host.state;
			},
			saveLocalStorage: (_key: string, value: unknown) => {
				host.localStorageWrites += 1;
				if (_key.includes(":device-name:")) {
					if (host.failDeviceNameSave) throw new Error(host.failDeviceNameSave);
					host.deviceNameRecord = structuredClone(value);
					return;
				}
				if (_key.includes(":credential:")) {
					host.credentialValue = structuredClone(value);
					return host.credentialValue;
				}
				if (_key.includes(":settings-sync:")) {
					if (host.failLocalSave || host.failSettingsSave)
						throw new Error("local storage write failed");
					host.localSettings = structuredClone(value);
					return host.localSettingsSave?.(value);
				}
				host.calls.push("saveLocalStorage");
				if (host.failLocalSave) throw new Error("local storage write failed");
				if (!host.failSave) host.state = structuredClone(value);
			},
		};
		requestUrl = (..._args: unknown[]) => host.calls.push("requestUrl");
		saveData = (...args: unknown[]) => {
			host.calls.push("saveData");
			return host.saveDataAction?.(args[0]);
		};
		saveSecretStorage = (..._args: unknown[]) =>
			host.calls.push("saveSecretStorage");
	},
}));

vi.mock("../src/sync/create-publication", () => ({
	/** Captures the active label while leaving controller and event lifetimes real. */
	createPublication: (...args: unknown[]) => {
		const deviceName = args[4] as string;
		const options = args[5] as {
			onConflictCopy?: (path: string) => void;
		};
		host.conflictNotice = options.onConflictCopy ?? null;
		host.compositionNames.push(deviceName);
		return {
			publication: {
				/** Captures explicit events admitted by the real controller. */
				observe: async (event: PublicationEvent) => {
					host.publicationStages.push("observe");
					host.publicationEvents.push(structuredClone(event));
				},
				scan: async () => {
					host.publicationStages.push("scan");
					if (host.cycleFailure) throw host.cycleFailure;
				},
				flush: async () => {
					host.publicationStages.push("flush");
				},
			},
			reconciliation: {
				lastHead: null,
				reconcile: async () => {
					host.publicationStages.push("reconcile");
				},
				/** Counts actual controller cycles and waits at a test-selected boundary. */
				resume: async () => {
					host.publicationStages.push("resume");
					host.syncCycles += 1;
					const apply = host.syncApply;
					if (apply) {
						host.syncApply = null;
						apply();
					}
					const gate = host.cycleGate;
					if (!gate) return;
					host.cycleGate = null;
					gate.started();
					await gate.wait;
				},
				enroll: async () => undefined,
				replay: async () => {
					host.publicationStages.push("replay");
					const gate = host.cycleGate;
					if (!gate) return;
					host.cycleGate = null;
					gate.started();
					await gate.wait;
				},
				close: () => undefined,
			},
			readVaultSummary: async () => null,
			/** Records disposal of one effect composition without closing the controller. */
			dispose: () => host.compositionDisposals.push(deviceName),
		};
	},
}));

vi.mock("../src/settings", () => ({
	/** Captures settings callbacks without rendering Obsidian controls. */
	VaultwireSettingTab: class {
		/** Captures server, device-name, and sync callbacks from plugin composition. */
		constructor(...args: unknown[]) {
			const getSession = args[3] as () => DeviceSession;
			host.connectAction = async () =>
				getSession()
					.connect()
					.then(() => undefined);
			host.serverUrlChange = args[5] as (url: string) => Promise<void>;
			host.deviceNameChange = args[6] as (name: string) => Promise<void>;
			host.syncActions = args[10] as CapturedSyncActions;
			host.settingsSyncPolicyChange =
				args[11] as typeof host.settingsSyncPolicyChange;
			host.openMemoryPanel = args[12] as () => void;
		}

		/** Rebuilds settings controls after one-time settings data import. */
		display(): void {}

		/** Counts visible status refreshes from real plugin action callbacks. */
		refreshStatus(): void {
			host.statusRefreshes += 1;
		}
	},
}));

import type { App, PluginManifest } from "obsidian";
import {
	DeviceSession,
	type DeviceSessionHost,
	DeviceSessionNetworkError,
} from "../src/auth/device-session";
import { VaultEventAdapter } from "../src/infrastructure/vault-events";
import VaultwirePlugin from "../src/main";
import { MemoryPanel } from "../src/memory/memory-panel";
import { OwnerMemoryClient } from "../src/memory/owner-client";
import {
	type OwnerSession,
	OwnerSessionUnavailableError,
} from "../src/memory/owner-session";
import { getAttentionKey } from "../src/sync/attention";
import { DesktopSyncController } from "../src/sync/desktop-sync";
import { DeviceJournal } from "../src/sync/device-journal";
import { SyncTransportError } from "../src/sync/remote-text";
import type { SyncStatusProjection } from "../src/sync/sync-status";
import { ownerStateFixture, PROJECT_A } from "./fixtures/owner-memory";

/** Starts a plugin with real controller and vault-event owners. */
async function startConnectedPlugin(
	connectDuringRestore = true,
): Promise<VaultwirePlugin> {
	vi.useFakeTimers();
	vi.stubGlobal("window", {
		setTimeout: (callback: () => void, delay: number) =>
			globalThis.setTimeout(callback, delay),
		clearTimeout: (handle: number) => globalThis.clearTimeout(handle),
		setInterval: (callback: () => void, delay: number) =>
			globalThis.setInterval(callback, delay),
		clearInterval: (handle: number) => globalThis.clearInterval(handle),
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});
	vi.stubGlobal("document", {
		visibilityState: "visible",
		hasFocus: () => true,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});
	vi.spyOn(DeviceSession.prototype, "restore").mockImplementation(
		async function (this: DeviceSession) {
			if (!connectDuringRestore) return;
			const sessionHost = Reflect.get(this, "host") as DeviceSessionHost;
			sessionHost.statusChanged("connected");
		},
	);
	const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
	await plugin.onload();
	const controller = Reflect.get(
		plugin,
		"desktopSync",
	) as DesktopSyncController | null;
	await controller?.waitForIdle();
	return plugin;
}

/** Settles queued promise turns after the real controller drains an event. */
async function settleController(
	controller: DesktopSyncController,
): Promise<void> {
	for (let turn = 0; turn < 6; turn += 1) {
		await Promise.resolve();
		await controller.waitForIdle();
	}
}

/** Waits for queued sync transitions and any cycle they admitted. */
async function settleSyncEffects(plugin: VaultwirePlugin): Promise<void> {
	await (Reflect.get(plugin, "syncEffectTail") as Promise<void>);
	const controller = Reflect.get(
		plugin,
		"desktopSync",
	) as DesktopSyncController | null;
	await controller?.waitForIdle();
	await (Reflect.get(plugin, "syncEffectTail") as Promise<void>);
}

/** Sends one synthetic Obsidian callback through the registered production adapter. */
function emitVaultEvent(event: string, ...args: unknown[]): void {
	const listeners = host.vaultListeners.filter(
		(candidate) => candidate.event === event,
	);
	if (listeners.length === 0)
		throw new Error(`Vault ${event} listener is not registered`);
	for (const listener of listeners) listener.callback(...args);
}

/** Reads the status projection owned by the active plugin lifecycle. */
function currentSyncStatus(plugin: VaultwirePlugin): SyncStatusProjection {
	const status = Reflect.apply(
		Reflect.get(plugin, "syncStatus") as () => SyncStatusProjection | null,
		plugin,
		[],
	);
	if (!status) throw new Error("Plugin status projection is unavailable");
	return status;
}

describe("VaultwirePlugin device-local lifecycle", () => {
	beforeEach(() => {
		host.calls.splice(0);
		host.notices.splice(0);
		host.conflictNotice = null;
		host.protocolAction = "";
		host.protocolHandler = null;
		host.layoutReady = null;
		host.openedFiles.splice(0);
		host.settingsTab = null;
		host.openMemoryPanel = null;
		host.views.clear();
		host.commands.clear();
		host.viewStates.splice(0);
		host.localStorageWrites = 0;
		host.requestUrl = null;
		host.statusRefreshes = 0;
		host.settingsData = null;
		host.deviceNameRecord = null;
		host.failDeviceNameSave = null;
		host.syncDeviceName = "Lifecycle desktop";
		host.localSettings = null;
		host.credentialReads = 0;
		host.credentialValue = null;
		host.connectAction = null;
		host.files.clear();
		host.configDir = ".obsidian";
		host.pathLookups.splice(0);
		host.syncApply = null;
		host.directories.clear();
		host.directories.add(".obsidian/plugins");
		host.directories.add(".obsidian/plugins/vaultwire");
		host.files.set(".obsidian/community-plugins.json", "[]");
		host.localSettingsSave = null;
		host.serverUrlChange = null;
		host.deviceNameChange = null;
		host.settingsSyncPolicyChange = null;
		host.syncActions = null;
		host.saveDataAction = null;
		host.state = null;
		host.payloads.clear();
		host.unavailablePaths.clear();
		host.failSave = false;
		host.failLocalSave = false;
		host.failSettingsSave = false;
		host.loadState = null;
		host.vaultListeners.splice(0);
		host.compositionNames.splice(0);
		host.compositionDisposals.splice(0);
		host.publicationEvents.splice(0);
		host.publicationStages.splice(0);
		host.syncCycles = 0;
		host.cycleFailure = null;
		host.cycleGate = null;
	});

	it.each(["resume", "device-name"] as const)(
		"preserves 429 diagnostics after %s catches settle",
		async (recoveryPath) => {
			const plugin = await startConnectedPlugin();
			try {
				/** Reads safe failure fields after plugin and controller catches settle. */
				const status = () =>
					Reflect.apply(
						Reflect.get(plugin, "syncStatus") as () => unknown,
						plugin,
						[],
					) as {
						failure: {
							transportClass: string;
							code: string | null;
							retryAfterSeconds: string | null;
						} | null;
					};
				const updateName = host.deviceNameChange;
				const failure = new SyncTransportError(
					429,
					"admission_limited",
					null,
					"30",
				);
				host.cycleFailure = failure;
				if (recoveryPath === "resume") {
					host.syncActions?.pause();
					await settleSyncEffects(plugin);
					host.syncActions?.resume();
					await settleSyncEffects(plugin);
				} else {
					if (!updateName) throw new Error("Device name callback is missing");
					await updateName("diagnostic test device");
					await settleSyncEffects(plugin);
				}

				expect(status().failure).toEqual({
					transportClass: "4xx",
					code: "admission_limited",
					retryAfterSeconds: "30",
				});
			} finally {
				plugin.onunload();
				vi.useRealTimers();
				vi.unstubAllGlobals();
			}
		},
	);

	it("shows a safe host-network failure through the real controller", async () => {
		const plugin = await startConnectedPlugin();
		try {
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			host.cycleFailure = new DeviceSessionNetworkError();
			await controller.syncNow().catch(() => undefined);
			await controller.waitForIdle();
			const status = Reflect.apply(
				Reflect.get(plugin, "syncStatus") as () => unknown,
				plugin,
				[],
			) as { failure: { transportClass: string; code: string | null } | null };

			expect(status.failure).toEqual({
				transportClass: "network",
				code: null,
				retryAfterSeconds: null,
			});
			expect(JSON.stringify(status)).not.toContain("private");
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("dismisses one attention row through the plugin callback and refreshes status", async () => {
		const plugin = await startConnectedPlugin();
		try {
			const journal = Reflect.get(plugin, "journal") as DeviceJournal;
			await journal.recordAttention("notes/dismiss.md", "Owner review needed");
			await journal.recordAttention("notes/keep.md", "Keep this attention");
			const item = journal.snapshot().attention[0];
			if (!item) throw new Error("Expected an attention item");
			const key = getAttentionKey(item);
			const actions = host.syncActions;
			if (!actions) throw new Error("Plugin sync actions were not registered");
			const refreshesBefore = host.statusRefreshes;

			actions.dismissAttention(key);

			await vi.waitFor(() =>
				expect(host.statusRefreshes).toBeGreaterThan(refreshesBefore),
			);
			expect(journal.snapshot().attention).toEqual([
				{ path: "notes/keep.md", reason: "Keep this attention" },
			]);
			expect((host.state as { attention: unknown[] }).attention).toEqual(
				journal.snapshot().attention,
			);
			expect(currentSyncStatus(plugin).attention).toHaveLength(1);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("dismisses informational rows through the plugin callback and refreshes status", async () => {
		const plugin = await startConnectedPlugin();
		try {
			const journal = Reflect.get(plugin, "journal") as DeviceJournal;
			await journal.recordAttention(
				"notes/info.md",
				"Local text met newer remote content",
			);
			await journal.recordAttention("notes/keep.md", "Owner review needed");
			const actions = host.syncActions;
			if (!actions) throw new Error("Plugin sync actions were not registered");
			const refreshesBefore = host.statusRefreshes;

			actions.dismissInformationalAttention();

			await vi.waitFor(() =>
				expect(host.statusRefreshes).toBeGreaterThan(refreshesBefore),
			);
			expect(journal.snapshot().attention).toEqual([
				{ path: "notes/keep.md", reason: "Owner review needed" },
			]);
			expect((host.state as { attention: unknown[] }).attention).toEqual(
				journal.snapshot().attention,
			);
			expect(currentSyncStatus(plugin).attention).toHaveLength(1);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it.each(["individual", "bulk"] as const)(
		"retains attention and refreshes the storage warning after %s dismissal fails",
		async (kind) => {
			const plugin = await startConnectedPlugin();
			try {
				const journal = Reflect.get(plugin, "journal") as DeviceJournal;
				await journal.recordAttention(
					"notes/failure.md",
					"Local text met newer remote content",
				);
				await journal.recordAttention("notes/owner.md", "Owner review needed");
				const before = journal.snapshot().attention;
				const actions = host.syncActions;
				if (!actions)
					throw new Error("Plugin sync actions were not registered");
				const refreshesBefore = host.statusRefreshes;
				host.failSave = true;

				if (kind === "individual") {
					const item = before[0];
					if (!item) throw new Error("Expected attention before failure");
					actions.dismissAttention(getAttentionKey(item));
				} else actions.dismissInformationalAttention();

				await vi.waitFor(() =>
					expect(currentSyncStatus(plugin).storageFailure).toBe(true),
				);
				expect(host.statusRefreshes).toBeGreaterThan(refreshesBefore);
				expect(journal.snapshot().attention).toEqual(before);
				expect((host.state as { attention: unknown[] }).attention).toEqual(
					before,
				);
			} finally {
				plugin.onunload();
				vi.useRealTimers();
				vi.unstubAllGlobals();
			}
		},
	);

	it("classifies application failures as other and retains session times after recovery", async () => {
		const plugin = await startConnectedPlugin();
		try {
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			/** Reads only safe cycle diagnostics from the plugin's live projection. */
			const status = () =>
				Reflect.apply(
					Reflect.get(plugin, "syncStatus") as () => unknown,
					plugin,
					[],
				) as {
					failure: { transportClass: string } | null;
					lastFailureAt: string | null;
					lastSuccessAt: string | null;
				};
			vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));
			host.cycleFailure = new Error("private application detail");
			await controller.syncNow().catch(() => undefined);
			await controller.waitForIdle();
			expect(status()).toMatchObject({
				failure: { transportClass: "other" },
				lastFailureAt: "2026-11-09T12:00:00.000Z",
			});
			expect(JSON.stringify(status())).not.toContain(
				"private application detail",
			);

			vi.setSystemTime(new Date("2026-11-09T12:01:00.000Z"));
			host.cycleFailure = null;
			await controller.syncNow();
			expect(status()).toMatchObject({
				failure: null,
				lastFailureAt: "2026-11-09T12:00:00.000Z",
				lastSuccessAt: "2026-11-09T12:01:00.000Z",
			});
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("suspends a hidden mobile document and recovers when it becomes visible", async () => {
		host.calls.push("mobile-platform");
		const plugin = await startConnectedPlugin();
		try {
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				value: "hidden",
			});
			Reflect.apply(
				Reflect.get(plugin, "visibilityHandler") as () => void,
				plugin,
				[],
			);
			await settleController(controller);
			const cyclesWhileHidden = host.syncCycles;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(host.syncCycles).toBe(cyclesWhileHidden);

			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				value: "visible",
			});
			Reflect.apply(
				Reflect.get(plugin, "visibilityHandler") as () => void,
				plugin,
				[],
			);
			await settleSyncEffects(plugin);
			expect(host.syncCycles).toBe(cyclesWhileHidden + 1);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("keeps the 300-second hidden polling interval on desktop", async () => {
		const plugin = await startConnectedPlugin();
		try {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				value: "hidden",
			});
			Reflect.apply(
				Reflect.get(plugin, "visibilityHandler") as () => void,
				plugin,
				[],
			);
			await settleSyncEffects(plugin);
			const cyclesBeforePoll = host.syncCycles;
			await vi.advanceTimersByTimeAsync(300_000);
			await settleSyncEffects(plugin);
			expect(host.syncCycles).toBeGreaterThan(cyclesBeforePoll);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("defers sync until connected credential restore completes", async () => {
		vi.stubGlobal("window", {
			setTimeout: () => 1,
			clearTimeout: () => undefined,
			setInterval: () => 2,
			clearInterval: () => undefined,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		});
		vi.stubGlobal("document", {
			visibilityState: "hidden",
			hasFocus: () => false,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		});
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		const startSync = vi.fn();
		Reflect.set(plugin, "startSync", startSync);
		let startsDuringRestore = -1;
		const restore = vi
			.spyOn(DeviceSession.prototype, "restore")
			.mockImplementation(async () => {
				const session = Reflect.get(plugin, "session");
				const sessionHost = Reflect.get(session, "host") as DeviceSessionHost;
				sessionHost.statusChanged("connected");
				startsDuringRestore = startSync.mock.calls.length;
			});

		try {
			await plugin.onload();
			expect(startsDuringRestore).toBe(0);
			expect(startSync).toHaveBeenCalledOnce();
			const session = Reflect.get(plugin, "session");
			const sessionHost = Reflect.get(session, "host") as DeviceSessionHost;
			sessionHost.statusChanged("connected");
			expect(startSync).toHaveBeenCalledTimes(2);
		} finally {
			plugin.onunload();
			Reflect.deleteProperty(plugin, "startSync");
			restore.mockRestore();
			vi.unstubAllGlobals();
		}
	});
	it("restores device-local Pause before startup and saves Resume locally", async () => {
		host.settingsData = { coexistenceMode: true, syncPaused: true };
		host.state = {
			version: 1,
			device_id: "018f47b2-5c00-7000-8000-000000000001",
			pending_ops: [],
			sync_paused: true,
		};
		const plugin = await startConnectedPlugin();
		try {
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);
			expect(host.publicationStages).toEqual([]);
			expect(host.syncCycles).toBe(0);
			host.syncActions?.resume();
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(false);
			expect(host.state).toMatchObject({ sync_paused: false });
			expect(host.settingsData).toEqual({
				coexistenceMode: true,
				syncPaused: true,
			});
			expect(host.syncCycles).toBeGreaterThan(0);
			host.syncActions?.pause();
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);
			expect(host.state).toMatchObject({ sync_paused: true });
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("ignores shared Pause settings when no local Pause record exists", async () => {
		host.settingsData = { coexistenceMode: true, syncPaused: true };
		const plugin = await startConnectedPlugin();
		try {
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(false);
			expect(host.syncCycles).toBeGreaterThan(0);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("keeps Pause active and reports attention when its local save fails", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.failLocalSave = true;
			host.syncActions?.pause();
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);
			expect(
				(Reflect.get(plugin, "journal") as DeviceJournal).attentionReason,
			).toBeTruthy();
			expect(Reflect.get(plugin, "settingsValue")).not.toHaveProperty(
				"syncPaused",
			);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("keeps Resume blocked when its local save fails", async () => {
		host.state = {
			version: 1,
			device_id: "018f47b2-5c00-7000-8000-000000000001",
			pending_ops: [],
			sync_paused: true,
		};
		const plugin = await startConnectedPlugin();
		try {
			host.failLocalSave = true;
			host.syncActions?.resume();
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);
			expect(host.syncCycles).toBe(0);
			expect(
				(Reflect.get(plugin, "journal") as DeviceJournal).attentionReason,
			).toBeTruthy();
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("shows the fixed conflict notice with the new copy path", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.conflictNotice?.(
				"notes/a (conflict Test Device 1970-01-01 0000 r2).md",
			);
			expect(host.notices).toEqual([
				"Vaultwire kept your version as notes/a (conflict Test Device 1970-01-01 0000 r2).md",
			]);
		} finally {
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("does not persist a stale Pause after plugin unload", async () => {
		const plugin = await startConnectedPlugin();
		const journal = Reflect.get(plugin, "journal") as DeviceJournal;
		host.syncActions?.pause();
		plugin.onunload();
		await Promise.resolve();
		await Promise.resolve();
		expect(journal.snapshot().sync_paused).toBe(false);
		expect(host.state).toMatchObject({ sync_paused: false });
	});

	it("keeps historical work unchanged when capture fences plugin reload", async () => {
		host.settingsData = { coexistenceMode: true };
		const plugin = await startConnectedPlugin(false);
		const journal = Reflect.get(plugin, "journal") as DeviceJournal;
		const epoch = "d".repeat(32);
		await journal.resetEpoch(epoch);
		await journal.enqueue(
			{
				op: "put",
				path: "history/queued.md",
				precondition: { kind: "absent" },
			},
			new TextEncoder().encode("historical operation payload"),
		);
		await journal.beginApply({
			seq: 2,
			op: "put",
			path: "history/pending-apply.md",
			etag: `"${epoch}.2"`,
			hash: "e".repeat(64),
			origin: "remote",
			at: 100,
		});
		await journal.recordAttention("history/attention.md", "historical blocker");
		host.syncActions?.pause();
		const session = Reflect.get(plugin, "session") as DeviceSession;
		const sessionHost = Reflect.get(session, "host") as DeviceSessionHost;
		sessionHost.statusChanged("connected");
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		const fixture = "oab-10.1/dev-1/simulated-eviction.md";
		host.unavailablePaths.add(`${fixture}.icloud`);
		emitVaultEvent("delete", { path: fixture });
		await settleController(controller);
		emitVaultEvent("create", { path: `${fixture}.icloud` });
		await settleController(controller);
		const captured = journal.snapshot();
		const historical = structuredClone({
			pending_ops: captured.pending_ops,
			pending_apply: captured.pending_apply,
			attention: captured.attention,
		});
		expect(captured.coexistence_confirmations).toHaveLength(1);
		expect(captured.unavailable_paths).toContain(fixture);
		plugin.onunload();
		host.publicationStages.splice(0);
		host.syncCycles = 0;

		const reloaded = await startConnectedPlugin();
		try {
			await settleSyncEffects(reloaded);
			const afterReload = (
				Reflect.get(reloaded, "journal") as DeviceJournal
			).snapshot();
			expect(afterReload.coexistence_confirmations).toEqual(
				captured.coexistence_confirmations,
			);
			expect(afterReload.unavailable_paths).toContain(fixture);
			expect(afterReload.base[`${fixture}.icloud`]).toBeUndefined();
			expect(
				afterReload.pending_ops.some(
					(operation: (typeof afterReload.pending_ops)[number]) =>
						operation.path === `${fixture}.icloud` ||
						(operation.op === "rename" && operation.to === `${fixture}.icloud`),
				),
			).toBe(false);
			expect({
				pending_ops: afterReload.pending_ops,
				pending_apply: afterReload.pending_apply,
				attention: afterReload.attention,
			}).toEqual(historical);
			expect(host.publicationStages).toEqual([]);
			expect(host.syncCycles).toBe(0);
		} finally {
			reloaded.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("stops starting later recovery stages after mobile suspension", async () => {
		host.calls.push("mobile-platform");
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		let startCycle: (() => void) | undefined;
		let releaseCycle: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			startCycle = resolve;
		});
		const release = new Promise<void>((resolve) => {
			releaseCycle = resolve;
		});
		host.publicationStages.splice(0);
		host.cycleGate = { started: () => startCycle?.(), wait: release };
		const cycle = controller.syncNow();
		await started;
		try {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				value: "hidden",
			});
			Reflect.apply(
				Reflect.get(plugin, "visibilityHandler") as () => void,
				plugin,
				[],
			);
			releaseCycle?.();
			await cycle;
			await settleSyncEffects(plugin);
			expect(host.publicationStages).toEqual(["resume"]);
		} finally {
			releaseCycle?.();
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("stops later cycle stages when capture begins during recovery", async () => {
		host.settingsData = { coexistenceMode: true };
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		const journal = Reflect.get(plugin, "journal") as DeviceJournal;
		/** Reads only safe cycle diagnostics from the plugin's live projection. */
		const status = () =>
			Reflect.apply(
				Reflect.get(plugin, "syncStatus") as () => unknown,
				plugin,
				[],
			) as {
				failure: unknown;
				lastSuccessAt: string | null;
			};
		const lastSuccessAt = status().lastSuccessAt;
		vi.setSystemTime(new Date("2026-11-10T12:00:00.000Z"));
		let startCycle: (() => void) | undefined;
		let releaseCycle: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			startCycle = resolve;
		});
		const release = new Promise<void>((resolve) => {
			releaseCycle = resolve;
		});
		host.publicationStages.splice(0);
		host.cycleGate = { started: () => startCycle?.(), wait: release };
		const cycle = controller.syncNow();
		await started;
		try {
			emitVaultEvent("delete", { path: "notes/captured.md" });
			for (let turn = 0; turn < 20; turn += 1) {
				if (journal.snapshot().coexistence_confirmations.length > 0) break;
				await Promise.resolve();
			}
			expect(journal.snapshot().coexistence_confirmations).toHaveLength(1);
			releaseCycle?.();
			await cycle;
			expect(host.publicationStages).toEqual(["resume"]);
			expect(status().lastSuccessAt).toBe(lastSuccessAt);
			expect(status().failure).toBeNull();
		} finally {
			releaseCycle?.();
			plugin.onunload();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("creates a paused controller after connection from a disconnected state", async () => {
		const plugin = await startConnectedPlugin(false);
		try {
			expect(Reflect.get(plugin, "sessionStatus")).toBe("disconnected");
			expect(Reflect.get(plugin, "desktopSync")).toBeNull();
			host.syncActions?.pause();
			await settleSyncEffects(plugin);
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);

			const session = Reflect.get(plugin, "session") as DeviceSession;
			const sessionHost = Reflect.get(session, "host") as DeviceSessionHost;
			sessionHost.statusChanged("connected");
			await settleSyncEffects(plugin);

			const controller = Reflect.get(plugin, "desktopSync");
			const adapter = Reflect.get(plugin, "vaultEvents");
			expect(controller).toBeInstanceOf(DesktopSyncController);
			expect(adapter).toBeInstanceOf(VaultEventAdapter);
			expect(Reflect.get(controller, "paused")).toBe(true);
			expect(host.syncCycles).toBe(0);

			emitVaultEvent("modify", { path: "connected-before-resume.md" });
			expect((controller as DesktopSyncController).isBusy).toBe(true);
			expect(host.publicationEvents).toEqual([]);
			host.syncActions?.resume();
			await settleSyncEffects(plugin);

			expect(Reflect.get(plugin, "syncPaused")).toBe(false);
			expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
			expect(host.publicationEvents).toEqual([
				{ type: "modify", path: "connected-before-resume.md" },
			]);
			expect(host.syncCycles).toBeGreaterThan(0);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("recreates a paused controller after paused server replacement reconnects", async () => {
		const plugin = await startConnectedPlugin();
		try {
			const originalController = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			host.syncActions?.pause();
			await settleSyncEffects(plugin);
			const updateServer = host.serverUrlChange;
			if (!updateServer)
				throw new Error("Server URL callback was not registered");
			await updateServer("https://replacement-service.test");
			expect(Reflect.get(plugin, "desktopSync")).toBeNull();
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);
			expect(Reflect.get(plugin, "sessionStatus")).toBe("disconnected");
			host.syncCycles = 0;

			const replacement = Reflect.get(plugin, "session") as DeviceSession;
			const replacementHost = Reflect.get(
				replacement,
				"host",
			) as DeviceSessionHost;
			replacementHost.statusChanged("connected");
			await settleSyncEffects(plugin);

			const controller = Reflect.get(plugin, "desktopSync");
			const adapter = Reflect.get(plugin, "vaultEvents");
			expect(controller).toBeInstanceOf(DesktopSyncController);
			expect(controller).not.toBe(originalController);
			expect(adapter).toBeInstanceOf(VaultEventAdapter);
			expect(Reflect.get(controller, "paused")).toBe(true);
			expect(host.syncCycles).toBe(0);

			emitVaultEvent("delete", { path: "replacement-before-resume.md" });
			expect((controller as DesktopSyncController).isBusy).toBe(true);
			expect(host.publicationEvents).toEqual([]);
			host.syncActions?.resume();
			await settleSyncEffects(plugin);

			expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
			expect(Reflect.get(plugin, "syncPaused")).toBe(false);
			expect(host.publicationEvents).toEqual([
				{ type: "delete", path: "replacement-before-resume.md" },
			]);
			expect(host.syncCycles).toBeGreaterThan(0);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("opens one local journal without network requests or vault mutation", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		plugin.onunload();

		expect(host.calls).toEqual([
			"loadLocalStorage",
			"saveLocalStorage",
			"loadLocalStorage",
		]);
		expect(plugin.attentionReason).toBeNull();
	});

	it("wires the exact Obsidian callback action to the session adapter", async () => {
		const callback = vi
			.spyOn(DeviceSession.prototype, "callback")
			.mockResolvedValue();
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect(host.protocolAction).toBe("vaultwire/callback");
		expect(host.settingsTab).not.toBeNull();
		host.protocolHandler?.({
			action: "vaultwire/callback",
			code: "synthetic-code",
			state: "synthetic-state",
		});
		await Promise.resolve();
		expect(callback).toHaveBeenCalledWith({
			action: "vaultwire/callback",
			code: "synthetic-code",
			state: "synthetic-state",
		});
		plugin.onunload();
		callback.mockRestore();
	});

	it("registers the memory view, its command and the settings opener", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect([...host.views.keys()]).toEqual(["vaultwire-memory"]);
		expect(host.commands.get("open-memory-panel")?.name).toBe(
			"Open memory panel",
		);
		host.openMemoryPanel?.();
		host.commands.get("open-memory-panel")?.callback();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(host.viewStates).toEqual([
			{ type: "vaultwire-memory", active: true },
			{ type: "vaultwire-memory", active: true },
		]);
		plugin.onunload();
	});

	it("routes callbacks with the real owner claim and never writes the owner token", async () => {
		const origin = "https://vaultwire.mmorillo.dev";
		host.requestUrl = (request) => {
			if (request.url.endsWith("/.well-known/oauth-authorization-server"))
				return {
					status: 200,
					json: {
						issuer: origin,
						registration_endpoint: `${origin}/oauth/register`,
						authorization_endpoint: `${origin}/authorize`,
						token_endpoint: `${origin}/oauth/token`,
						response_types_supported: ["code"],
						grant_types_supported: ["authorization_code", "refresh_token"],
						code_challenge_methods_supported: ["S256"],
					},
				};
			if (request.url === `${origin}/oauth/token`)
				return {
					status: 200,
					json: {
						access_token: "synthetic-owner-token",
						token_type: "Bearer",
						expires_in: 900,
						scope: "owner:memory",
					},
				};
			if (request.url === `${origin}/console/v1/memory`)
				return { status: 200, text: JSON.stringify(ownerStateFixture) };
			if (request.url === `${origin}/console/v1/memory/actions`)
				return { status: 200, text: JSON.stringify({ owner_revision: 8 }) };
			throw new Error(`unexpected request ${request.url}`);
		};
		const clientId = vi
			.spyOn(DeviceSession.prototype, "getClientId")
			.mockReturnValue("device-client");
		const deviceCallback = vi
			.spyOn(DeviceSession.prototype, "callback")
			.mockResolvedValue();
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const owner = Reflect.apply(
			Reflect.get(plugin, "currentOwnerSession") as () => OwnerSession,
			plugin,
			[],
		);
		const credentialBefore = structuredClone(host.credentialValue);
		const filesBefore = new Map(host.files);
		host.calls.splice(0);
		host.localStorageWrites = 0;

		const replaced = new URL(await owner.approve()).searchParams.get("state");
		const ownerState = new URL(await owner.approve()).searchParams.get("state");
		host.protocolHandler?.({ code: "device-code", state: "device-state" });
		host.protocolHandler?.({ code: "stale-code", state: replaced ?? "" });
		host.protocolHandler?.({ code: "owner-code", state: ownerState ?? "" });
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(deviceCallback).toHaveBeenCalledTimes(1);
		expect(deviceCallback).toHaveBeenCalledWith({
			code: "device-code",
			state: "device-state",
		});
		expect(host.notices).toContain(
			"Owner approval is no longer pending. Approve again in the memory panel.",
		);
		expect(owner.status()).toBe("approved");

		const client = new OwnerMemoryClient((path, options) =>
			owner.request(path, options),
		);
		expect((await client.readState()).ok).toBe(true);
		expect(
			await client.act({
				action: "set_project_state",
				project_id: PROJECT_A,
				state: "suspended",
				expected_owner_revision: 7,
			}),
		).toEqual({ ok: true, value: { owner_revision: 8 } });

		expect(host.calls).toEqual([]);
		expect(host.localStorageWrites).toBe(0);
		expect(host.credentialValue).toEqual(credentialBefore);
		expect(host.files).toEqual(filesBefore);

		plugin.onunload();
		expect(Reflect.get(plugin, "ownerSession")).toBeNull();
		expect(() =>
			Reflect.apply(
				Reflect.get(plugin, "currentOwnerSession") as () => OwnerSession,
				plugin,
				[],
			),
		).toThrow(OwnerSessionUnavailableError);
		clientId.mockRestore();
		deviceCallback.mockRestore();
	});

	it("closes the owner session when the server URL changes", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const owner = Reflect.apply(
			Reflect.get(plugin, "currentOwnerSession") as () => OwnerSession,
			plugin,
			[],
		);
		const close = vi.spyOn(owner, "close");
		const serverChanged = vi.spyOn(MemoryPanel.prototype, "serverChanged");
		const load = vi.spyOn(MemoryPanel.prototype, "load");
		host.views.get("vaultwire-memory")?.({});
		await host.serverUrlChange?.("https://other.test");
		expect(close).toHaveBeenCalledOnce();
		expect(serverChanged).toHaveBeenCalledOnce();
		expect(load).not.toHaveBeenCalled();
		expect(Reflect.get(plugin, "ownerSession")).toBeNull();
		plugin.onunload();
		serverChanged.mockRestore();
		load.mockRestore();
	});

	it("holds an early action until asynchronous session restore completes", async () => {
		vi.useFakeTimers();
		vi.stubGlobal("window", {
			setTimeout: (callback: () => void, delay: number) =>
				globalThis.setTimeout(callback, delay),
			clearTimeout: (handle: number) => globalThis.clearTimeout(handle),
			setInterval: (callback: () => void, delay: number) =>
				globalThis.setInterval(callback, delay),
			clearInterval: (handle: number) => globalThis.clearInterval(handle),
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		});
		vi.stubGlobal("document", {
			visibilityState: "visible",
			hasFocus: () => true,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		});
		const syncNow = vi.spyOn(DesktopSyncController.prototype, "syncNow");
		const restore = vi
			.spyOn(DeviceSession.prototype, "restore")
			.mockImplementation(async function (this: DeviceSession) {
				const sessionHost = Reflect.get(this, "host") as DeviceSessionHost;
				sessionHost.statusChanged("connected");
			});
		const readStarted = Promise.withResolvers<void>();
		const finishRead = Promise.withResolvers<unknown>();
		host.loadState = () => {
			host.loadState = null;
			readStarted.resolve();
			return finishRead.promise;
		};
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		const opening = plugin.onload();
		try {
			await readStarted.promise;
			expect(host.openActionHandler).not.toBeNull();
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "early.md",
			});
			host.layoutReady?.();
			expect(Reflect.get(plugin, "pendingOpenPath")).toBe("early.md");
			finishRead.resolve(null);
			await opening;
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController | null;
			if (!controller)
				throw new Error("Connected sync controller is unavailable");
			expect(syncNow).toHaveBeenCalledTimes(2);
			host.files.set("early.md", "Applied after restore");
			emitVaultEvent(
				"create",
				Object.assign(new TFile(), { path: "early.md" }),
			);
			await Promise.resolve();
			expect(host.openedFiles).toEqual(["early.md"]);
		} finally {
			plugin.onunload();
			finishRead.resolve(null);
			await opening.catch(() => undefined);
			restore.mockRestore();
			syncNow.mockRestore();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("opens the note applied during a cold-start request cycle once", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController | null;
		if (!controller)
			throw new Error("Connected sync controller is unavailable");
		const syncNow = vi.spyOn(controller, "syncNow");
		const target = "Folder/Café Note.md";
		host.syncApply = () => {
			host.files.set(target, "Applied by the requested sync cycle");
			emitVaultEvent(
				"rename",
				Object.assign(new TFile(), { path: target }),
				"old.md",
			);
		};
		try {
			expect(host.openActionHandler).not.toBeNull();
			host.openActionHandler?.({ action: "vaultwire/open", file: target });
			expect(syncNow).not.toHaveBeenCalled();
			host.layoutReady?.();
			await controller.waitForIdle();
			await Promise.resolve();
			expect(syncNow).toHaveBeenCalledTimes(1);
			expect(host.openedFiles).toEqual([target]);
			expect(host.syncApply).toBeNull();
		} finally {
			plugin.onunload();
			syncNow.mockRestore();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("opens a target when sync emits only its rename event", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.layoutReady?.();
			const target = "renamed/Note.md";
			host.openActionHandler?.({ action: "vaultwire/open", file: target });
			host.files.set(target, "Renamed note");
			emitVaultEvent(
				"rename",
				Object.assign(new TFile(), { path: target }),
				"source.md",
			);
			await Promise.resolve();
			expect(host.openedFiles).toEqual([target]);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("rechecks the exact target when requested sync settles without an event", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController | null;
		if (!controller)
			throw new Error("Connected sync controller is unavailable");
		let releaseCycle: (() => void) | undefined;
		let markCycleStarted: (() => void) | undefined;
		const cycleStarted = new Promise<void>((resolve) => {
			markCycleStarted = resolve;
		});
		host.cycleGate = {
			started: () => markCycleStarted?.(),
			wait: new Promise<void>((resolve) => {
				releaseCycle = resolve;
			}),
		};
		try {
			host.layoutReady?.();
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "settled.md",
			});
			await cycleStarted;
			host.files.set("settled.md", "Applied without a delivered event");
			releaseCycle?.();
			await controller.waitForIdle();
			await Promise.resolve();
			expect(host.openedFiles).toEqual(["settled.md"]);
		} finally {
			releaseCycle?.();
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("does not open a stale target when its shared sync cycle settles", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController | null;
		if (!controller)
			throw new Error("Connected sync controller is unavailable");
		let releaseCycle: (() => void) | undefined;
		let markCycleStarted: (() => void) | undefined;
		const cycleStarted = new Promise<void>((resolve) => {
			markCycleStarted = resolve;
		});
		host.cycleGate = {
			started: () => markCycleStarted?.(),
			wait: new Promise<void>((resolve) => {
				releaseCycle = resolve;
			}),
		};
		try {
			host.layoutReady?.();
			host.openActionHandler?.({ action: "vaultwire/open", file: "stale.md" });
			await cycleStarted;
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "current.md",
			});
			host.files.set("stale.md", "Stale target");
			releaseCycle?.();
			await controller.waitForIdle();
			await Promise.resolve();
			expect(host.openedFiles).toEqual([]);
			expect(Reflect.get(plugin, "pendingOpenPath")).toBe("current.md");
		} finally {
			releaseCycle?.();
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("opens an indexed target without starting another sync", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.layoutReady?.();
			host.files.set("Folder/Existing Note.md", "Existing fixture");
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			const syncNow = vi.spyOn(controller, "syncNow");
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "Folder/Existing Note.md",
			});
			await Promise.resolve();
			expect(host.openedFiles).toEqual(["Folder/Existing Note.md"]);
			expect(syncNow).not.toHaveBeenCalled();
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("rejects configuration paths and extra URL credentials", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.layoutReady?.();
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			const syncNow = vi.spyOn(controller, "syncNow");
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: ".obsidian/plugins/secret.md",
			});
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "notes/secret.md",
				access_token: "private-token",
			} as never);
			expect(syncNow).not.toHaveBeenCalled();
			expect(host.openedFiles).toEqual([]);
			expect(host.notices).toEqual([
				"Vaultwire could not open this note link",
				"Vaultwire could not open this note link",
			]);
			expect(host.notices.join(" ")).not.toContain("private-token");
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("rejects the active configuration root but allows a near-match folder", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.configDir = "workspace-settings";
			host.layoutReady?.();
			host.pathLookups.splice(0);
			host.files.set("workspace-settings/secret.md", "Private config");
			host.files.set("workspace-settings-copy/Note.md", "Ordinary note");
			const controller = Reflect.get(
				plugin,
				"desktopSync",
			) as DesktopSyncController;
			const syncNow = vi.spyOn(controller, "syncNow");
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "workspace-settings",
			});
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "workspace-settings/secret.md",
			});
			expect(host.pathLookups).not.toContain("workspace-settings");
			expect(host.pathLookups).not.toContain("workspace-settings/secret.md");
			expect(syncNow).not.toHaveBeenCalled();
			expect(host.openedFiles).toEqual([]);
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "workspace-settings-copy/Note.md",
			});
			await Promise.resolve();
			expect(host.openedFiles).toEqual(["workspace-settings-copy/Note.md"]);
			expect(syncNow).not.toHaveBeenCalled();
			syncNow.mockRestore();
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("reports an offline request without starting a sync", async () => {
		const plugin = await startConnectedPlugin(false);
		try {
			host.layoutReady?.();
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "offline.md",
			});
			expect(host.notices).toContain("Vaultwire cannot sync this note now");
			expect(Reflect.get(plugin, "pendingOpenPath")).toBeNull();
			expect(host.openedFiles).toEqual([]);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("supersedes an exact-target waiter and opens only the latest path", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.layoutReady?.();
			host.openActionHandler?.({ action: "vaultwire/open", file: "old.md" });
			host.openActionHandler?.({ action: "vaultwire/open", file: "new.md" });
			host.files.set("old.md", "Old target");
			emitVaultEvent("create", Object.assign(new TFile(), { path: "old.md" }));
			expect(host.openedFiles).toEqual([]);
			host.files.set("new.md", "New target");
			emitVaultEvent("create", Object.assign(new TFile(), { path: "new.md" }));
			await Promise.resolve();
			expect(host.openedFiles).toEqual(["new.md"]);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("times out a missing target and removes its exact-path listeners", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.layoutReady?.();
			const listenersBefore = host.vaultListeners.filter(
				(listener) =>
					listener.event === "create" || listener.event === "modify",
			).length;
			host.openActionHandler?.({
				action: "vaultwire/open",
				file: "folder/missing.md",
			});
			const listenersDuring = host.vaultListeners.filter(
				(listener) =>
					listener.event === "create" || listener.event === "modify",
			).length;
			expect(listenersDuring).toBe(listenersBefore + 2);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(host.notices).toContain(
				"Vaultwire could not find the note after sync",
			);
			expect(
				host.vaultListeners.filter(
					(listener) =>
						listener.event === "create" || listener.event === "modify",
				).length,
			).toBe(listenersBefore);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("cancels pending note opens when sync pauses", async () => {
		const plugin = await startConnectedPlugin();
		try {
			host.layoutReady?.();
			host.openActionHandler?.({ action: "vaultwire/open", file: "paused.md" });
			host.syncActions?.pause();
			await settleSyncEffects(plugin);
			host.files.set("paused.md", "Arrived while paused");
			emitVaultEvent(
				"create",
				Object.assign(new TFile(), { path: "paused.md" }),
			);
			await Promise.resolve();
			expect(host.openedFiles).toEqual([]);
			const pendingPath = Reflect.get(plugin, "pendingOpenPath");
			expect(pendingPath).toBeNull();
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("cancels pending note opens when the plugin unloads", async () => {
		const plugin = await startConnectedPlugin();
		host.layoutReady?.();
		host.openActionHandler?.({ action: "vaultwire/open", file: "unload.md" });
		const staleWatcher = host.vaultListeners.find(
			(listener) => listener.event === "create",
		);
		if (!staleWatcher)
			throw new Error("Open target watcher was not registered");
		plugin.onunload();
		host.files.set("unload.md", "Arrived after unload");
		staleWatcher.callback(Object.assign(new TFile(), { path: "unload.md" }));
		await Promise.resolve();
		expect(host.openedFiles).toEqual([]);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("records a localStorage write failure as attention", async () => {
		host.failSave = true;
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect(plugin.attentionReason).toBe(
			"Device journal storage needs attention",
		);
		expect(host.calls).toEqual([
			"loadLocalStorage",
			"saveLocalStorage",
			"loadLocalStorage",
		]);
		expect(host.state).toBeNull();
	});

	it("does not install a journal opened after unload", async () => {
		let finishRead: ((value: unknown) => void) | undefined;
		let markReadStarted: (() => void) | undefined;
		const readStarted = new Promise<void>((resolve) => {
			markReadStarted = resolve;
		});
		host.loadState = () => {
			host.loadState = null;
			return new Promise((resolve) => {
				finishRead = resolve;
				markReadStarted?.();
			});
		};
		const close = vi.spyOn(DeviceJournal.prototype, "close");
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		const opening = plugin.onload();
		await readStarted;
		plugin.onunload();
		finishRead?.(null);
		await opening;
		expect(close).toHaveBeenCalledOnce();
		close.mockRestore();
	});

	it("closes a settings candidate when unload occurs during saveData", async () => {
		const close = vi.spyOn(DeviceSession.prototype, "close");
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		let releaseSave: (() => void) | undefined;
		let markSaveStarted: (() => void) | undefined;
		const saveStarted = new Promise<void>((resolve) => {
			markSaveStarted = resolve;
		});
		host.saveDataAction = () =>
			new Promise((resolve) => {
				releaseSave = resolve;
				markSaveStarted?.();
			});
		const update = host.serverUrlChange;
		if (!update) throw new Error("Settings callback was not registered");
		const pending = update("https://next-service.test");
		await saveStarted;
		plugin.onunload();
		releaseSave?.();
		await expect(pending).rejects.toThrow();
		expect(close).toHaveBeenCalledTimes(2);
		close.mockRestore();
	});

	it("keeps the real controller and event adapter across paused and debounced name changes", async () => {
		const plugin = await startConnectedPlugin();
		try {
			const controller = Reflect.get(plugin, "desktopSync");
			const adapter = Reflect.get(plugin, "vaultEvents");
			const journal = Reflect.get(plugin, "journal");
			const journalState = structuredClone(
				Reflect.get(journal, "snapshot").call(journal),
			);
			expect(controller).toBeInstanceOf(DesktopSyncController);
			expect(adapter).toBeInstanceOf(VaultEventAdapter);
			const update = host.deviceNameChange;
			if (!update) throw new Error("Device name callback was not registered");

			host.syncActions?.pause();
			emitVaultEvent("delete", { path: "paused-delete.md" });
			await update("device with paused delete");
			expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
			expect(Reflect.get(plugin, "vaultEvents")).toBe(adapter);
			expect(Reflect.get(plugin, "syncPaused")).toBe(true);
			host.syncActions?.resume();
			await settleController(controller as DesktopSyncController);
			expect(Reflect.get(plugin, "syncPaused")).toBe(false);
			expect(Reflect.get(controller, "paused")).toBe(false);
			expect(host.publicationEvents).toEqual([
				{ type: "delete", path: "paused-delete.md" },
			]);

			host.syncActions?.pause();
			emitVaultEvent(
				"rename",
				{ path: "renamed-target.md" },
				"rename-source.md",
			);
			await update("device with paused rename");
			expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
			expect(Reflect.get(plugin, "vaultEvents")).toBe(adapter);
			host.syncActions?.resume();
			await settleController(controller as DesktopSyncController);
			expect(host.publicationEvents).toEqual([
				{ type: "delete", path: "paused-delete.md" },
				{
					type: "rename",
					path: "rename-source.md",
					to: "renamed-target.md",
				},
			]);

			emitVaultEvent("modify", { path: "debounced-modify.md" });
			await update("device with debounced event");
			expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
			expect(Reflect.get(plugin, "vaultEvents")).toBe(adapter);
			await settleController(controller as DesktopSyncController);
			expect(host.publicationEvents).toEqual([
				{ type: "delete", path: "paused-delete.md" },
				{
					type: "rename",
					path: "rename-source.md",
					to: "renamed-target.md",
				},
				{ type: "modify", path: "debounced-modify.md" },
			]);
			expect(
				host.publicationEvents.filter((event) => event.type === "delete"),
			).toHaveLength(1);
			expect(host.compositionNames).toContain("device with paused delete");
			expect(host.compositionNames).toContain("device with paused rename");
			expect(host.compositionNames).toContain("device with debounced event");
			expect(Reflect.get(plugin, "journal")).toBe(journal);
			expect(Reflect.get(journal, "snapshot").call(journal)).toEqual(
				journalState,
			);
		} finally {
			plugin.onunload();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("rejects a stale name change after real controller work settles", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		let releaseWork: (() => void) | undefined;
		let markWorkStarted: (() => void) | undefined;
		const workStarted = new Promise<void>((resolve) => {
			markWorkStarted = resolve;
		});
		host.cycleGate = {
			started: () => markWorkStarted?.(),
			wait: new Promise<void>((resolve) => {
				releaseWork = resolve;
			}),
		};
		const cycle = controller.syncNow();
		await workStarted;
		const update = host.deviceNameChange;
		if (!update) throw new Error("Device name callback was not registered");
		const older = update("obsolete device name");
		for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
		const newer = update("current device name");
		releaseWork?.();
		await cycle;
		await expect(older).rejects.toThrow("Device name update is stale");
		await newer;
		await settleController(controller);

		expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
		expect(controller.isBusy).toBe(false);
		expect(Reflect.get(controller, "closed")).toBe(false);
		expect(Reflect.get(controller, "paused")).toBe(false);
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			deviceName: "current device name",
		});
		expect(host.compositionNames).toContain("obsolete device name");
		expect(host.compositionDisposals).toContain("obsolete device name");
		expect(host.compositionNames).toContain("current device name");
		plugin.onunload();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("resumes old effects when a newer name save fails during quiescence", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		let releaseWork: (() => void) | undefined;
		let markWorkStarted: (() => void) | undefined;
		const workStarted = new Promise<void>((resolve) => {
			markWorkStarted = resolve;
		});
		host.cycleGate = {
			started: () => markWorkStarted?.(),
			wait: new Promise<void>((resolve) => {
				releaseWork = resolve;
			}),
		};
		const cycle = controller.syncNow();
		await workStarted;
		const update = host.deviceNameChange;
		if (!update) throw new Error("Device name callback was not registered");
		const older = update("older device name");
		for (let turn = 0; turn < 12; turn += 1) {
			if (Reflect.get(controller, "paused")) break;
			await Promise.resolve();
		}
		expect(Reflect.get(controller, "paused")).toBe(true);
		host.failDeviceNameSave = "newer settings write failed";
		const newer = update("newer device name");
		releaseWork?.();
		await cycle;
		await expect(older).rejects.toThrow("Device name update is stale");
		await expect(newer).rejects.toThrow("newer settings write failed");
		await settleController(controller);

		expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
		expect(Reflect.get(controller, "closed")).toBe(false);
		expect(Reflect.get(controller, "paused")).toBe(false);
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			deviceName: "Lifecycle desktop",
		});
		expect(host.compositionDisposals).toContain("older device name");
		expect(host.compositionDisposals).toContain("newer device name");
		plugin.onunload();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("keeps the active controller when device-name persistence fails", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		const initialCompositionCount = host.compositionNames.length;
		host.failDeviceNameSave = "settings write failed";
		const update = host.deviceNameChange;
		if (!update) throw new Error("Device name callback was not registered");

		await expect(update("unsaved device name")).rejects.toThrow(
			"settings write failed",
		);
		expect(Reflect.get(plugin, "desktopSync")).toBe(controller);
		expect(Reflect.get(controller, "paused")).toBe(false);
		expect(Reflect.get(controller, "closed")).toBe(false);
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			deviceName: "Lifecycle desktop",
		});
		expect(host.compositionNames).toHaveLength(initialCompositionCount + 1);
		expect(host.compositionDisposals).toContain("unsaved device name");
		plugin.onunload();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("does not install a name composition after unload during controller quiescence", async () => {
		const plugin = await startConnectedPlugin();
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		let releaseWork: (() => void) | undefined;
		let markWorkStarted: (() => void) | undefined;
		const workStarted = new Promise<void>((resolve) => {
			markWorkStarted = resolve;
		});
		host.cycleGate = {
			started: () => markWorkStarted?.(),
			wait: new Promise<void>((resolve) => {
				releaseWork = resolve;
			}),
		};
		const cycle = controller.syncNow();
		await workStarted;
		const update = host.deviceNameChange;
		if (!update) throw new Error("Device name callback was not registered");
		const pending = update("unloaded device name");
		for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
		plugin.onunload();
		releaseWork?.();
		await cycle;
		await expect(pending).rejects.toThrow("Device name update is stale");

		expect(Reflect.get(plugin, "desktopSync")).toBeNull();
		expect(host.compositionNames).toContain("unloaded device name");
		expect(host.compositionDisposals).toContain("unloaded device name");
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("closes a server candidate that becomes stale during sync shutdown", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		Reflect.set(plugin, "sessionStatus", "connected");
		const initialSession = Reflect.get(plugin, "session");
		const buildSession = Reflect.get(plugin, "buildSession").bind(plugin);
		const candidates: unknown[] = [];
		Reflect.set(plugin, "buildSession", (url: string) => {
			const candidate = buildSession(url);
			candidates.push(candidate);
			return candidate;
		});
		let releaseShutdown: (() => void) | undefined;
		let markShutdownStarted: (() => void) | undefined;
		const shutdownStarted = new Promise<void>((resolve) => {
			markShutdownStarted = resolve;
		});
		let shutdownCount = 0;
		Reflect.set(
			plugin,
			"stopSync",
			vi.fn(() => {
				shutdownCount += 1;
				if (shutdownCount > 1) return Promise.resolve();
				return new Promise<void>((resolve) => {
					releaseShutdown = resolve;
					markShutdownStarted?.();
				});
			}),
		);
		const update = host.serverUrlChange;
		if (!update) throw new Error("Server URL callback was not registered");
		const older = update("https://older-service.test");
		await shutdownStarted;
		const staleCandidate = candidates[0] as DeviceSession;
		const closeStaleCandidate = vi.spyOn(staleCandidate, "close");
		const newer = update("https://newer-service.test");
		releaseShutdown?.();
		await expect(older).rejects.toThrow("Server setting update is stale");
		await newer;

		expect(candidates).toHaveLength(2);
		expect(closeStaleCandidate).toHaveBeenCalledOnce();
		expect(Reflect.get(plugin, "session")).toBe(candidates[1]);
		expect(Reflect.get(plugin, "session")).not.toBe(initialSession);
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			serverUrl: "https://newer-service.test",
		});
		plugin.onunload();
	});

	it("closes a server candidate when unload occurs during sync shutdown", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const buildSession = Reflect.get(plugin, "buildSession").bind(plugin);
		let candidate: DeviceSession | undefined;
		Reflect.set(plugin, "buildSession", (url: string) => {
			candidate = buildSession(url);
			return candidate;
		});
		let releaseShutdown: (() => void) | undefined;
		let markShutdownStarted: (() => void) | undefined;
		const shutdownStarted = new Promise<void>((resolve) => {
			markShutdownStarted = resolve;
		});
		Reflect.set(
			plugin,
			"stopSync",
			() =>
				new Promise<void>((resolve) => {
					releaseShutdown = resolve;
					markShutdownStarted?.();
				}),
		);
		const update = host.serverUrlChange;
		if (!update) throw new Error("Server URL callback was not registered");
		const pending = update("https://unloaded-service.test");
		await shutdownStarted;
		if (!candidate) throw new Error("Server candidate was not created");
		const closeCandidate = vi.spyOn(candidate, "close");
		plugin.onunload();
		releaseShutdown?.();

		await expect(pending).rejects.toThrow("Server setting update is stale");
		expect(closeCandidate).toHaveBeenCalledOnce();
		expect(Reflect.get(plugin, "session")).toBeNull();
	});

	it("settles the active cycle before changing policy and fully hydrating new scope", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const events: string[] = [];
		let releaseIdle: (() => void) | undefined;
		const idle = new Promise<void>((resolve) => {
			releaseIdle = resolve;
		});
		const controller = {
			close: () => events.push("close"),
			pause: () => events.push("pause"),
			waitForIdle: async () => {
				events.push("wait");
				await idle;
			},
			resume: async () => {
				events.push("resume");
			},
		};
		Reflect.set(plugin, "desktopSync", controller);
		Reflect.set(plugin, "sessionStatus", "connected");
		Reflect.set(plugin, "composition", {
			reconciliation: { reconcile: async () => events.push("reconcile") },
			publication: {
				scan: async () => events.push("scan"),
				flush: async () => events.push("flush"),
			},
			dispose: () => events.push("dispose"),
		});
		const settings = Reflect.get(plugin, "settingsValue") as {
			settingsSync: {
				enabled: boolean;
				appearance: boolean;
				core: boolean;
				communityPlugins: boolean;
			};
		};
		const policy = {
			enabled: true,
			appearance: true,
			core: false,
			communityPlugins: true,
		};
		const transition = Reflect.get(plugin, "changeSettingsSyncPolicy").call(
			plugin,
			Reflect.get(plugin, "lifecycleGeneration"),
			policy,
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(settings.settingsSync.enabled).toBe(false);
		expect(events).toEqual(["pause", "wait"]);
		releaseIdle?.();
		await transition;
		expect(settings.settingsSync).toEqual(policy);
		expect(events).toEqual([
			"pause",
			"wait",
			"reconcile",
			"scan",
			"flush",
			"resume",
		]);
		plugin.onunload();
	});

	it.each(["pause", "mobile-suspension", "revocation"] as const)(
		"blocks settings scope effects when %s occurs during persistence",
		async (interruption) => {
			const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
			await plugin.onload();
			const events: string[] = [];
			let releaseSave: (() => void) | undefined;
			let markSaveStarted: (() => void) | undefined;
			const saveStarted = new Promise<void>((resolve) => {
				markSaveStarted = resolve;
			});
			const saveGate = new Promise<void>((resolve) => {
				releaseSave = resolve;
			});
			host.localSettingsSave = async () => {
				markSaveStarted?.();
				await saveGate;
			};
			const controller = {
				close: () => events.push("close"),
				pause: () => events.push("pause"),
				waitForIdle: async () => undefined,
				resume: async () => events.push("resume"),
			};
			const composition = {
				reconciliation: {
					reconcile: async () => events.push("reconcile"),
				},
				publication: {
					scan: async () => events.push("scan"),
					flush: async () => events.push("flush"),
				},
				dispose: () => events.push("dispose"),
			};
			Reflect.set(plugin, "desktopSync", controller);
			Reflect.set(plugin, "sessionStatus", "connected");
			Reflect.set(plugin, "composition", composition);
			const update = host.settingsSyncPolicyChange;
			if (!update)
				throw new Error("Settings sync policy callback was not registered");
			const transition = update({
				enabled: true,
				appearance: false,
				core: true,
				communityPlugins: true,
			});
			await saveStarted;

			if (interruption === "pause") host.syncActions?.pause();
			if (interruption === "mobile-suspension") {
				host.calls.push("mobile-platform");
				vi.stubGlobal("document", { visibilityState: "hidden" });
			}
			if (interruption === "revocation")
				Reflect.set(plugin, "syncRevoked", true);
			releaseSave?.();
			await transition;
			await settleSyncEffects(plugin);

			expect(events).not.toContain("reconcile");
			expect(events).not.toContain("scan");
			expect(events).not.toContain("flush");
			expect(events).not.toContain("resume");
			expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
				settingsSync: {
					enabled: true,
					appearance: false,
					core: true,
					communityPlugins: true,
				},
			});
			if (interruption === "mobile-suspension") {
				vi.stubGlobal("document", { visibilityState: "visible" });
				await Reflect.get(plugin, "resumeSettingsScopeAfterVisibility").call(
					plugin,
				);
				expect(events).toContain("resume");
			}
			plugin.onunload();
			vi.unstubAllGlobals();
		},
	);

	it("keeps consent local when two devices share plugin settings", async () => {
		const first = new VaultwirePlugin({} as App, {} as PluginManifest);
		await first.onload();
		const policy = {
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		};
		await host.settingsSyncPolicyChange?.(policy);
		const firstLocal = structuredClone(host.localSettings);
		expect(firstLocal).toMatchObject({ policy, hydrationPending: true });
		host.settingsData = { settingsSync: policy };
		first.onunload();
		host.state = null;
		host.localSettings = null;
		const second = new VaultwirePlugin({} as App, {} as PluginManifest);
		await second.onload();
		expect(Reflect.get(second, "settingsValue").settingsSync.enabled).toBe(
			false,
		);
		second.onunload();
		host.localSettings = firstLocal;
		const restoredFirst = new VaultwirePlugin({} as App, {} as PluginManifest);
		await restoredFirst.onload();
		expect(
			Reflect.get(restoredFirst, "settingsValue").settingsSync.enabled,
		).toBe(true);
		restoredFirst.onunload();
	});

	it.each([
		["pause", false],
		["disconnection", false],
		["suspension", false],
		["persistence-pause", false],
		["pause", true],
		["disconnection", true],
		["suspension", true],
		["persistence-pause", true],
	] as const)(
		"retains scope hydration across %s with restart=%s before normal work",
		async (interruption, restart) => {
			const plugin = await startConnectedPlugin();
			const journal = Reflect.get(plugin, "journal") as DeviceJournal;
			await journal.resetEpoch("f".repeat(32));
			await journal.setCursor("f".repeat(32), 100);
			if (interruption === "pause") host.syncActions?.pause();
			if (interruption === "disconnection")
				Reflect.set(plugin, "sessionStatus", "disconnected");
			if (interruption === "suspension") {
				host.calls.push("mobile-platform");
				vi.stubGlobal("document", {
					visibilityState: "hidden",
					removeEventListener: () => undefined,
				});
			}
			if (interruption === "persistence-pause")
				host.localSettingsSave = async () => {
					host.syncActions?.pause();
				};
			await host.settingsSyncPolicyChange?.({
				enabled: true,
				appearance: true,
				core: true,
				communityPlugins: true,
			});
			expect(host.localSettings).toMatchObject({ hydrationPending: true });
			host.localSettingsSave = null;
			host.publicationStages.splice(0);
			host.calls.splice(0);
			let restored = plugin;
			if (restart) {
				plugin.onunload();
				await settleSyncEffects(plugin);
				restored = await startConnectedPlugin();
			} else {
				vi.stubGlobal("document", {
					visibilityState: "visible",
					hasFocus: () => true,
					removeEventListener: () => undefined,
				});
				Reflect.set(plugin, "sessionStatus", "connected");
				host.syncActions?.resume();
				await settleSyncEffects(plugin);
			}
			if (Reflect.get(restored, "syncPaused")) {
				host.syncActions?.resume();
				await settleSyncEffects(restored);
			}
			expect(host.publicationStages[0]).toBe("reconcile");
			expect(host.publicationStages).toContain("scan");
			expect(host.localSettings).toMatchObject({ hydrationPending: false });
			restored.onunload();
		},
	);

	it("starts a full scope pass instead of resuming a checkpoint from the old scope", async () => {
		const plugin = await startConnectedPlugin();
		host.syncActions?.pause();
		await settleSyncEffects(plugin);
		const journal = Reflect.get(plugin, "journal") as DeviceJournal;
		const epoch = "f".repeat(32);
		await journal.resetEpoch(epoch);
		await journal.setCursor(epoch, 100);
		await journal.setReconciliationCheckpoint({
			epoch,
			head_seq: 100,
			stage: "local",
			page_token: null,
			page_number: 1,
			local_paths: [],
			local_index: 0,
			pending_paths: [],
			remote_paths: [],
		});
		await host.settingsSyncPolicyChange?.({
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		});
		const composition = Reflect.get(plugin, "createSyncComposition").call(
			plugin,
		);
		composition.reconciliation.reconcile = async () => {
			expect(journal.snapshot().reconciliation).toBeNull();
			host.publicationStages.push("full-manifest");
		};
		Reflect.set(plugin, "composition", composition);
		host.publicationStages.splice(0);
		host.syncActions?.resume();
		await settleSyncEffects(plugin);
		expect(host.publicationStages[0]).toBe("full-manifest");
		expect(host.localSettings).toMatchObject({ hydrationPending: false });
		plugin.onunload();
	});

	it("retains the scope duty when reconciliation returns with an incomplete checkpoint", async () => {
		const plugin = await startConnectedPlugin();
		host.syncActions?.pause();
		await settleSyncEffects(plugin);
		await host.settingsSyncPolicyChange?.({
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		});
		expect(host.localSettings).toMatchObject({ hydrationPending: true });
		const journal = Reflect.get(plugin, "journal") as DeviceJournal;
		await settleSyncEffects(plugin);
		const composition = Reflect.get(plugin, "createSyncComposition").call(
			plugin,
		);
		composition.reconciliation.reconcile = async () => {
			const epoch = "f".repeat(32);
			await journal.resetEpoch(epoch);
			await journal.setReconciliationCheckpoint({
				epoch,
				head_seq: 100,
				stage: "manifest",
				page_token: null,
				page_number: 0,
				local_paths: [],
				local_index: 0,
				pending_paths: [".obsidian/app.json"],
				remote_paths: [".obsidian/app.json"],
			});
		};
		composition.publication.flush = async (options: { sentOnly?: boolean }) => {
			expect(options).toEqual({ sentOnly: true });
			host.publicationStages.push("retry-sent");
		};
		Reflect.set(plugin, "composition", composition);
		host.publicationStages.splice(0);
		host.syncActions?.resume();
		await settleSyncEffects(plugin);
		expect(host.localSettings).toMatchObject({ hydrationPending: true });
		expect(host.publicationStages).not.toContain("scan");
		expect(host.publicationStages).toContain("retry-sent");
		plugin.onunload();
	});

	it("hydrates before retained event admission after a paused scope expansion", async () => {
		const plugin = await startConnectedPlugin();
		host.syncActions?.pause();
		await settleSyncEffects(plugin);
		await host.settingsSyncPolicyChange?.({
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		});
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		await controller.observe({ type: "modify", path: ".obsidian/app.json" });
		host.publicationStages.splice(0);
		host.syncActions?.resume();
		await settleSyncEffects(plugin);
		expect(host.publicationStages[0]).toBe("reconcile");
		expect(host.publicationStages).toContain("observe");
		plugin.onunload();
	});

	it("keeps the hydration duty when its completion save fails", async () => {
		const plugin = await startConnectedPlugin(false);
		await host.settingsSyncPolicyChange?.({
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		});
		plugin.onunload();
		host.publicationStages.splice(0);
		host.failSettingsSave = true;
		const restored = await startConnectedPlugin();
		expect(host.publicationStages).not.toContain("scan");
		expect(Reflect.get(restored, "settingsHydrationPending")).toBe(true);
		restored.onunload();
	});

	it("persists settings sync switches with the master opt-in policy", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const saved: unknown[] = [];
		host.localSettingsSave = async (data) => {
			saved.push(structuredClone(data));
		};
		const update = host.settingsSyncPolicyChange;
		if (!update)
			throw new Error("Settings sync policy callback was not registered");
		await update({
			enabled: true,
			appearance: true,
			core: false,
			communityPlugins: true,
		});
		expect(saved[0]).toEqual(
			expect.objectContaining({
				policy: {
					enabled: true,
					appearance: true,
					core: false,
					communityPlugins: true,
				},
			}),
		);
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			settingsSync: {
				enabled: true,
				appearance: true,
				core: false,
				communityPlugins: true,
			},
		});
		plugin.onunload();
	});

	it("saves an edited device name only in device-local storage", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const saved: unknown[] = [];
		host.saveDataAction = async (data) => {
			saved.push(structuredClone(data));
		};
		const update = host.deviceNameChange;
		if (!update) throw new Error("Device name callback was not registered");
		await update("oab-8.8 dev-1");
		expect(saved).toEqual([]);
		expect(host.deviceNameRecord).toEqual({
			name: "oab-8.8 dev-1",
			source: "edited",
		});
		await expect(update("bad\u0000name")).rejects.toThrow(
			"Device name is invalid",
		);
		expect(Reflect.get(plugin, "settingsValue")).toEqual({
			serverUrl: "https://vaultwire.mmorillo.dev",
			deviceName: "oab-8.8 dev-1",
			coexistenceMode: false,
			settingsSync: {
				enabled: false,
				appearance: true,
				core: true,
				communityPlugins: true,
			},
		});
		plugin.onunload();
	});

	it("computes and stores a device name on first load", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect(host.deviceNameRecord).toEqual({
			name: "Lifecycle desktop",
			source: "computed",
		});
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			deviceName: "Lifecycle desktop",
		});
		plugin.onunload();
	});

	it("keeps a stored device name when the computed sources change", async () => {
		host.deviceNameRecord = { name: "Kept name", source: "computed" };
		host.syncDeviceName = "New sync name";
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect(Reflect.get(plugin, "settingsValue")).toMatchObject({
			deviceName: "Kept name",
		});
		plugin.onunload();
	});

	it("ignores a shared data.json device name and leaves it in the file", async () => {
		host.settingsData = {
			serverUrl: "https://saved-service.test",
			deviceName: "oab-8.8 dev-2",
			coexistenceMode: false,
			syncPaused: true,
		};
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect(Reflect.get(plugin, "settingsValue")).toEqual({
			serverUrl: "https://saved-service.test",
			deviceName: "Lifecycle desktop",
			coexistenceMode: false,
			settingsSync: {
				enabled: false,
				appearance: true,
				core: true,
				communityPlugins: true,
			},
		});
		expect(host.deviceNameRecord).toEqual({
			name: "Lifecycle desktop",
			source: "computed",
		});
		const saved: unknown[] = [];
		host.saveDataAction = async (data) => {
			saved.push(structuredClone(data));
		};
		await host.serverUrlChange?.("https://next-service.test");
		expect(saved).toEqual([
			{
				serverUrl: "https://next-service.test",
				deviceName: "oab-8.8 dev-2",
				coexistenceMode: false,
			},
		]);
		expect(Reflect.get(plugin, "syncPaused")).toBe(false);
		plugin.onunload();
	});

	it("serializes overlapping server URL saves and keeps the latest update", async () => {
		const close = vi.spyOn(DeviceSession.prototype, "close");
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		let releaseFirst: (() => void) | undefined;
		let markFirstStarted: (() => void) | undefined;
		const firstStarted = new Promise<void>((resolve) => {
			markFirstStarted = resolve;
		});
		const savedUrls: string[] = [];
		host.saveDataAction = async (data) => {
			const url = (data as { serverUrl: string }).serverUrl;
			savedUrls.push(url);
			if (url === "https://first-service.test")
				await new Promise<void>((resolve) => {
					releaseFirst = resolve;
					markFirstStarted?.();
				});
		};
		const update = host.serverUrlChange;
		if (!update) throw new Error("Settings callback was not registered");
		const first = update("https://first-service.test");
		await firstStarted;
		const second = update("https://second-service.test");
		releaseFirst?.();
		await expect(first).rejects.toThrow();
		await second;
		expect(savedUrls).toEqual([
			"https://first-service.test",
			"https://second-service.test",
		]);
		expect(close).toHaveBeenCalledTimes(2);
		plugin.onunload();
		close.mockRestore();
	});

	it("catches rejected Sync now promises at the settings boundary", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const failure = new Error("cycle failed");
		const syncNow = Promise.reject<void>(failure);
		const syncNowCatch = vi.spyOn(syncNow, "catch");
		Reflect.set(plugin, "desktopSync", {
			/** Returns the controlled rejected cycle promise. */
			syncNow: () => syncNow,
			/** Satisfies plugin teardown for the injected controller double. */
			close: () => undefined,
		});
		host.syncActions?.syncNow();
		await expect(syncNow).rejects.toThrow("cycle failed");
		expect(syncNowCatch).toHaveBeenCalledOnce();
		expect(host.syncActions).not.toHaveProperty("rebuild");
		plugin.onunload();
	});

	it("starts sync after an owner confirms a captured destructive event", async () => {
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		const confirm = vi.fn().mockResolvedValue({ key: "operation" });
		const syncNow = vi.fn().mockResolvedValue(undefined);
		Reflect.set(plugin, "coexistence", { confirm });
		Reflect.set(plugin, "desktopSync", {
			syncNow,
			/** Satisfies plugin teardown for the controller test double. */
			close: () => undefined,
		});
		host.syncActions?.confirmCoexistence("confirmation");
		await Promise.resolve();
		await Promise.resolve();
		expect(confirm).toHaveBeenCalledWith("confirmation");
		expect(syncNow).toHaveBeenCalledOnce();
		plugin.onunload();
	});

	it("records journal initialization failure as attention without erasing state", async () => {
		host.state = { version: 99, device_id: "invalid", pending_ops: [] };
		const plugin = new VaultwirePlugin({} as App, {} as PluginManifest);
		await plugin.onload();
		expect(plugin.attentionReason).toBe(
			"Device journal storage needs attention",
		);
		expect(host.calls).toEqual(["loadLocalStorage"]);
		expect(host.state).toEqual({
			version: 99,
			device_id: "invalid",
			pending_ops: [],
		});
	});
});
