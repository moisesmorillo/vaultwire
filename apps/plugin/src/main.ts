import {
	DeviceSession,
	DeviceSessionNetworkError,
	type DeviceSessionStatus,
} from "@plugin/auth/device-session";
import { sanitizeDeviceName } from "@plugin/device-name";
import { ObsidianCredentialStorage } from "@plugin/infrastructure/credential-storage";
import {
	loadDeviceName,
	saveDeviceNameRecord,
} from "@plugin/infrastructure/device-name-source";
import { ObsidianDeviceStorage } from "@plugin/infrastructure/device-storage";
import { ObsidianOAuthTransport } from "@plugin/infrastructure/oauth-transport";
import {
	readSettingsSyncConfiguration,
	saveSettingsSyncConfiguration,
} from "@plugin/infrastructure/settings-sync-storage";
import { SyncTransportError } from "@plugin/infrastructure/sync-transport";
import { ObsidianTextVault } from "@plugin/infrastructure/text-vault";
import { VaultEventAdapter } from "@plugin/infrastructure/vault-events";
import {
	RecentOwnerConsents,
	routeAuthorizationCallback,
} from "@plugin/memory/callback-route";
import { confirmInModal } from "@plugin/memory/confirm-modal";
import { MemoryPanel } from "@plugin/memory/memory-panel";
import { MEMORY_VIEW_TYPE, MemoryView } from "@plugin/memory/memory-view";
import { OwnerMemoryClient } from "@plugin/memory/owner-client";
import {
	OwnerSession,
	OwnerSessionUnavailableError,
} from "@plugin/memory/owner-session";
import { Notice, Platform, Plugin, TFile } from "@plugin/obsidian-api";
import { type VaultwireSettings, VaultwireSettingTab } from "@plugin/settings";
import { CoexistenceController } from "@plugin/sync/coexistence";
import {
	CoexistenceEffectBlockedError,
	CoexistenceEffectFence,
} from "@plugin/sync/coexistence-effect-fence";
import {
	createPublication,
	type PublicationComposition,
} from "@plugin/sync/create-publication";
import { DesktopSyncController } from "@plugin/sync/desktop-sync";
import {
	DEVICE_JOURNAL_ATTENTION_REASON,
	DeviceJournal,
} from "@plugin/sync/device-journal";
import {
	classifyEnrollmentPath,
	DEFAULT_SETTINGS_SYNC_POLICY,
	type SettingsSyncPolicy,
} from "@plugin/sync/enrollment-scope";
import { PublicationEventAuthority } from "@plugin/sync/publication";
import type { DeleteResponseDiagnostic } from "@plugin/sync/remote-text";
import {
	projectSyncStatus,
	type SyncFailureDiagnostic,
} from "@plugin/sync/sync-status";
import {
	OBSIDIAN_OPEN_ACTION,
	PathSchema,
	pathKey,
	type VaultReadResult,
} from "@vaultwire/protocol";
import type {
	App,
	EventRef,
	ObsidianProtocolData,
	PluginManifest,
	WorkspaceLeaf,
} from "obsidian";

/** Default canonical HTTPS service origin stored as a non-secret plugin setting. */
const DEFAULT_SERVER_URL = "https://vaultwire.mmorillo.dev";

/** Owns device-local enrollment and starts serialized synchronization after connection restore. */
export default class VaultwirePlugin extends Plugin {
	/** Active journal for this plugin lifecycle, or null when unavailable. */
	private journal: DeviceJournal | null = null;
	/** Active authorization controller, replaced only when its non-secret server URL changes. */
	private session: DeviceSession | null = null;
	/**
	 * Owner console session of the memory view, built on first use for the current service origin.
	 * It holds its token in memory only. Closing the last memory view or unloading drops it.
	 */
	private ownerSession: OwnerSession | null = null;
	/** Service origin of `ownerSession`, or `null` when no owner session exists. */
	private ownerSessionOrigin: string | null = null;
	/**
	 * States of recent owner consents of this lifecycle. A late owner callback with one of them
	 * gets an owner notice and never reaches the device session.
	 */
	private readonly recentOwnerConsents = new RecentOwnerConsents();
	/** `true` between load and unload. Outside it, no owner session starts. */
	private ownerSessionsAllowed = false;
	/** Memory panels of the open memory views. An owner status change reloads each one. */
	private readonly memoryPanels = new Set<MemoryPanel>();
	/** Device-local credential storage selected by Obsidian capability availability. */
	private credentials: ObsidianCredentialStorage | null = null;
	/** Settings view that receives safe status refreshes while it is visible. */
	private settingsTab: VaultwireSettingTab | null = null;
	/** Shared application effect owners for the active credential and server lifetime. */
	private composition: PublicationComposition | null = null;
	/** Sole timer and event admission owner for desktop synchronization. */
	private desktopSync: DesktopSyncController | null = null;
	/** Preserves delete authority while the retained event queue spans composition replacements. */
	private publicationEventAuthority: PublicationEventAuthority | null = null;
	/** Obsidian event listener owner; every event enters the serialized loop. */
	private vaultEvents: VaultEventAdapter | null = null;
	/** Captures destructive events and metadata-only placeholder state for this lifecycle. */
	private coexistence: CoexistenceController | null = null;
	/** Shared capture and effect-admission authority for one journal lifetime. */
	private coexistenceEffectFence: CoexistenceEffectFence | null = null;
	/** Window visibility callback registered only for the active sync composition. */
	private visibilityHandler: (() => void) | null = null;
	/** Tracks safe lifecycle presentation independently from the credential status. */
	private syncPaused = false;
	/** Keeps status callbacks from starting sync before credential restore completes. */
	private sessionRestoreComplete = false;
	private syncActive = false;
	private syncRevoked = false;
	/** Safe active cycle failure, cleared only after a complete successful cycle. */
	private syncFailure: SyncFailureDiagnostic | null = null;
	/** UTC failure time retained for this plugin session after recovery. */
	private lastFailureAt: string | null = null;
	/** UTC completion time retained for this plugin session. */
	private lastSuccessAt: string | null = null;
	/** Safe metadata from the latest DELETE response, retained across pause. */
	private deleteResponseDiagnostic: DeleteResponseDiagnostic | null = null;
	private vaultSummary: VaultReadResult | null = null;
	/**
	 * Non-secret settings for this plugin lifecycle.
	 * The server URL and coexistence flag persist in data.json. The device name persists in vault local storage.
	 * The device name placeholder below is replaced during onload, before any session exists.
	 */
	private settingsValue: VaultwireSettings = {
		serverUrl: DEFAULT_SERVER_URL,
		deviceName: "Obsidian",
		coexistenceMode: false,
		settingsSync: { ...DEFAULT_SETTINGS_SYNC_POLICY },
	};
	/**
	 * Old shared `deviceName` value from data.json, or null.
	 * This version never uses it. Shared saves write it back unchanged, so older plugin versions keep their name.
	 */
	private legacySharedDeviceName: string | null = null;
	/** Durable full-manifest duty. Only completed hydration can clear this flag. */
	private settingsHydrationPending = false;
	/** Device-local storage adapter for the journal lifecycle. */
	private deviceStorage: ObsidianDeviceStorage | null = null;
	/** Safe enrollment status shown in settings. */
	private sessionStatus: DeviceSessionStatus = "disconnected";
	/** Fences asynchronous journal opens when unload or a newer load occurs. */
	private lifecycleGeneration = 0;
	/** Tracks workspace readiness before any target lookup. */
	private workspaceReady = false;
	/** Fences open requests when a newer target, pause, or unload takes ownership. */
	private openRequestGeneration = 0;
	/** Removes the active target watcher and deadline timer. */
	private pendingOpenCleanup: (() => void) | null = null;
	/** Holds only the exact validated target owned by the current link request. */
	private pendingOpenPath: string | null = null;
	/** Orders non-secret settings saves and fences every older update callback. */
	private settingsUpdateGeneration = 0;
	/** Serializes settings writes so the latest accepted values persist last. */
	private settingsSaveTail: Promise<void> = Promise.resolve();
	/** Serializes controller resumes and composition changes around retained event intent. */
	private syncEffectTail: Promise<void> = Promise.resolve();
	/** Fences a pending resume when the user selects Pause again. */
	private syncPauseGeneration = 0;
	/** Holds a transition-owned pause until a mobile host returns to visible state. */
	private pendingSettingsScopeResume: {
		lifecycle: number;
		update: number;
		controller: DesktopSyncController;
		composition: PublicationComposition;
		pauseGeneration: number;
	} | null = null;
	/** Safe user-facing reason when local journal initialization cannot proceed. */
	attentionReason: string | null = null;

	/** Binds the Obsidian host application and manifest to this plugin lifecycle. */
	constructor(app: App, manifest: PluginManifest) {
		super(app, manifest);
	}

	/** Opens validated device state and wires consent callback and settings controls. */
	async onload(): Promise<void> {
		const generation = ++this.lifecycleGeneration;
		this.sessionRestoreComplete = false;
		this.workspaceReady = false;
		this.registerObsidianProtocolHandler(
			OBSIDIAN_OPEN_ACTION,
			(params: ObsidianProtocolData) => {
				if (generation !== this.lifecycleGeneration) return;
				this.requestOpenTarget(params);
			},
		);
		this.ownerSessionsAllowed = true;
		this.registerView(MEMORY_VIEW_TYPE, (leaf) => this.createMemoryView(leaf));
		this.addCommand({
			id: "open-memory-panel",
			name: "Open memory panel",
			callback: () => {
				void this.openMemoryView();
			},
		});
		this.app.workspace.onLayoutReady(() => {
			if (generation !== this.lifecycleGeneration) return;
			this.workspaceReady = true;
			this.advanceOpenRequest(this.openRequestGeneration);
		});
		try {
			const stored = await this.loadData();
			if (stored && typeof stored === "object") {
				if (typeof stored.serverUrl === "string")
					this.settingsValue.serverUrl = stored.serverUrl;
				this.settingsValue.coexistenceMode = stored.coexistenceMode === true;
				this.legacySharedDeviceName =
					typeof stored.deviceName === "string" ? stored.deviceName : null;
			}
			this.settingsValue.deviceName = await loadDeviceName(this.app, Platform);
			const localSettings = readSettingsSyncConfiguration(this.app);
			Object.assign(this.settingsValue.settingsSync, localSettings.policy);
			this.settingsHydrationPending = localSettings.hydrationPending;
			this.deviceStorage = new ObsidianDeviceStorage(this.app);
			const journal = await DeviceJournal.open(this.deviceStorage);
			if (generation !== this.lifecycleGeneration) {
				journal.close();
				return;
			}
			this.journal = journal;
			this.syncPaused = journal.snapshot().sync_paused;
			this.coexistenceEffectFence = new CoexistenceEffectFence(
				() =>
					(this.journal?.snapshot().coexistence_confirmations.length ?? 0) > 0,
			);
			this.credentials = new ObsidianCredentialStorage(
				this.app,
				journal.snapshot().device_id,
			);
			const session = this.createSession();
			await session.restore().catch(() => undefined);
			if (generation !== this.lifecycleGeneration) {
				session.close();
				return;
			}
			this.sessionRestoreComplete = true;
			if (this.sessionStatus === "connected") this.startSync();
			this.advanceOpenRequest(this.openRequestGeneration);
			this.registerObsidianProtocolHandler(
				"vaultwire/callback",
				(params: ObsidianProtocolData) => {
					const callback = Object.fromEntries(
						Object.entries(params).map(([key, value]) => [key, String(value)]),
					);
					const routed = routeAuthorizationCallback(callback, {
						owner: this.ownerSession,
						device: this.session,
						recentOwnerStates: this.recentOwnerConsents,
					});
					routed?.completion.catch(() => {
						this.notice(
							routed.target === "owner"
								? "Owner approval failed"
								: routed.target === "stale_owner"
									? "Owner approval is no longer pending. Approve again in the memory panel."
									: "Device authorization failed",
						);
					});
				},
			);
			this.settingsTab = new VaultwireSettingTab(
				this.app,
				this,
				this.settingsValue,
				() => this.session ?? this.createSession(),
				this.credentials,
				(url) => {
					const update = ++this.settingsUpdateGeneration;
					const save = this.settingsSaveTail.then(async () => {
						if (!this.ownsSettingsUpdate(generation, update))
							throw new Error("Server setting update is stale");
						const nextSession = this.buildSession(url);
						try {
							await this.saveSharedSettings({ serverUrl: url });
						} catch (error) {
							nextSession.close();
							throw error;
						}
						if (!this.ownsSettingsUpdate(generation, update)) {
							nextSession.close();
							throw new Error("Server setting update is stale");
						}
						await this.stopSync();
						if (!this.ownsSettingsUpdate(generation, update)) {
							nextSession.close();
							throw new Error("Server setting update is stale");
						}
						const previousSession = this.session;
						this.session = nextSession;
						this.settingsValue.serverUrl = url;
						this.sessionStatus = "disconnected";
						previousSession?.close();
						this.closeOwnerSession("server_changed");
						this.settingsTab?.refreshStatus();
					});
					this.settingsSaveTail = save.then(
						() => undefined,
						() => undefined,
					);
					return save;
				},
				(name) => {
					const update = ++this.settingsUpdateGeneration;
					const save = this.settingsSaveTail.then(async () => {
						if (!this.ownsSettingsUpdate(generation, update))
							throw new Error("Device name update is stale");
						if (sanitizeDeviceName(name) !== name)
							throw new Error("Device name is invalid");
						const nextComposition =
							this.desktopSync && !this.syncRevoked
								? this.createSyncComposition(name)
								: null;
						try {
							await saveDeviceNameRecord(this.app, { name, source: "edited" });
						} catch (error) {
							nextComposition?.dispose();
							throw error;
						}
						if (!this.ownsSettingsUpdate(generation, update)) {
							nextComposition?.dispose();
							throw new Error("Device name update is stale");
						}
						await this.reconfigureDeviceName(
							generation,
							update,
							name,
							nextComposition,
						);
					});
					this.settingsSaveTail = save.then(
						() => undefined,
						() => undefined,
					);
					return save;
				},
				(enabled) => this.changeCoexistenceMode(generation, enabled),
				() => this.sessionStatus,
				() => this.syncStatus(),
				{
					syncNow: () => {
						this.runSyncAction(
							() => this.desktopSync?.syncNow() ?? Promise.resolve(),
						);
					},
					pause: () => {
						this.cancelOpenRequest();
						const controller = this.desktopSync;
						this.pendingSettingsScopeResume = null;
						this.syncPauseGeneration += 1;
						this.syncPaused = true;
						controller?.pause();
						this.settingsTab?.refreshStatus();
						this.runSyncAction(async () => {
							await this.persistSyncPaused(true, this.syncPauseGeneration);
							await this.disposePausedComposition(controller);
						});
					},
					resume: () => {
						this.runSyncAction(() => this.resumeSync());
					},
					reconnect: () => {
						void this.settingsTab?.startConnection();
					},
					openPath: (path) => {
						void this.openAttentionPath(path);
					},
					dismissAttention: (key) => {
						this.runSyncAction(async () => {
							try {
								await this.journal?.dismissAttention(key);
							} finally {
								this.settingsTab?.refreshStatus();
							}
						});
					},
					dismissInformationalAttention: () => {
						this.runSyncAction(async () => {
							try {
								await this.journal?.dismissInformationalAttention();
							} finally {
								this.settingsTab?.refreshStatus();
							}
						});
					},
					unsupportedFiles: () => this.filesByScope("unsupported"),
					excludedFiles: () => this.filesByScope("excluded"),
					confirmCoexistence: (id) => {
						this.runSyncAction(async () => {
							const operation = await this.coexistence?.confirm(id);
							this.settingsTab?.refreshStatus();
							if (operation && !this.syncPaused)
								await this.desktopSync?.syncNow();
						});
					},
					keepServerState: (id) => {
						this.runSyncAction(async () => {
							await this.coexistence?.keepServerState(id);
							this.settingsTab?.refreshStatus();
							if (!this.syncPaused) await this.desktopSync?.syncNow();
						});
					},
				},
				(policy) => this.changeSettingsSyncPolicy(generation, policy),
				() => {
					void this.openMemoryView();
				},
			);
			this.addSettingTab(this.settingsTab);
		} catch {
			if (generation === this.lifecycleGeneration)
				this.attentionReason = DEVICE_JOURNAL_ATTENTION_REASON;
		}
	}

	/** Blocks session and journal actions immediately without deleting local data. */
	onunload(): void {
		this.cancelOpenRequest();
		this.lifecycleGeneration += 1;
		this.sessionRestoreComplete = false;
		this.settingsUpdateGeneration += 1;
		this.releaseSyncOwners();
		this.desktopSync = null;
		this.session?.close();
		this.ownerSessionsAllowed = false;
		this.closeOwnerSession();
		this.journal?.close();
		this.session = null;
		this.journal = null;
	}

	/** Checks that one queued settings save still owns its plugin lifecycle and update order. */
	private ownsSettingsUpdate(lifecycle: number, update: number): boolean {
		return (
			lifecycle === this.lifecycleGeneration &&
			update === this.settingsUpdateGeneration
		);
	}

	/** Disposes pause-scoped effects only after work admitted before Pause settles. */
	private async disposePausedComposition(
		controller: DesktopSyncController | null,
	): Promise<void> {
		await this.serializeSyncEffect(async () => {
			await controller?.waitForIdle();
			if (controller !== this.desktopSync || !this.syncPaused) return;
			this.composition?.dispose();
			this.composition = null;
			this.settingsTab?.refreshStatus();
		});
	}

	/** Serializes one controller or composition transition and releases the queue after failure. */
	private serializeSyncEffect<T>(effect: () => Promise<T>): Promise<T> {
		const result = this.syncEffectTail.then(effect);
		this.syncEffectTail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	/** Replaces only label-dependent effects after the retained controller reaches idle. */
	private async reconfigureDeviceName(
		lifecycle: number,
		update: number,
		name: string,
		candidate: PublicationComposition | null,
	): Promise<void> {
		await this.serializeSyncEffect(async () => {
			if (!this.ownsSettingsUpdate(lifecycle, update)) {
				candidate?.dispose();
				throw new Error("Device name update is stale");
			}
			const controller = this.desktopSync;
			if (!controller || this.syncRevoked) {
				candidate?.dispose();
				this.settingsValue.deviceName = name;
				if (
					!controller &&
					this.sessionStatus === "connected" &&
					!this.syncPaused &&
					!this.syncRevoked
				)
					this.startSync();
				this.settingsTab?.refreshStatus();
				return;
			}

			const nextComposition = candidate ?? this.createSyncComposition(name);
			const previousComposition = this.composition;
			const shouldResume =
				this.sessionStatus === "connected" &&
				!this.syncPaused &&
				!this.syncRevoked;
			controller.pause();
			try {
				await controller.waitForIdle();
			} catch (error) {
				nextComposition.dispose();
				await this.resumeControllerIfOwned(
					controller,
					previousComposition,
					shouldResume,
				);
				throw error;
			}

			if (!this.ownsSettingsUpdate(lifecycle, update)) {
				nextComposition.dispose();
				await this.resumeControllerIfOwned(
					controller,
					previousComposition,
					shouldResume,
				);
				throw new Error("Device name update is stale");
			}
			if (controller !== this.desktopSync || this.syncRevoked) {
				nextComposition.dispose();
				this.settingsValue.deviceName = name;
				this.settingsTab?.refreshStatus();
				return;
			}

			this.composition = nextComposition;
			this.settingsValue.deviceName = name;
			this.vaultSummary = null;
			previousComposition?.dispose();
			await this.resumeControllerIfOwned(
				controller,
				nextComposition,
				shouldResume,
			);
			this.settingsTab?.refreshStatus();
		});
	}

	/** Resumes only when the controller and expected composition still own active sync. */
	private async resumeControllerIfOwned(
		controller: DesktopSyncController,
		composition: PublicationComposition | null,
		shouldResume: boolean,
	): Promise<void> {
		if (
			!shouldResume ||
			controller !== this.desktopSync ||
			this.composition !== composition ||
			this.syncPaused ||
			this.syncRevoked ||
			this.sessionStatus !== "connected"
		)
			return;
		try {
			await controller.resume();
		} catch (error) {
			this.reportSyncFailure(error);
		}
	}

	/** Builds a controller from the current service setting and device-local storage. */
	private createSession(): DeviceSession {
		const nextSession = this.buildSession(this.settingsValue.serverUrl);
		this.session = nextSession;
		return nextSession;
	}

	/** Saves Pause state in the device journal while lifecycle and generation remain current. */
	private persistSyncPaused(
		paused: boolean,
		generation: number,
	): Promise<void> {
		const lifecycle = this.lifecycleGeneration;
		const journal = this.journal;
		if (!journal)
			return Promise.reject(new Error("Device journal is unavailable"));
		return journal.setSyncPaused(
			paused,
			() =>
				lifecycle === this.lifecycleGeneration &&
				generation === this.syncPauseGeneration &&
				journal === this.journal,
		);
	}

	/** Confirms that one saved scope transition still owns its lifecycle and may admit effects. */
	private ownsSettingsScopeTransition(
		lifecycle: number,
		update: number,
		controller: DesktopSyncController,
		composition: PublicationComposition,
		pauseGeneration: number,
	): boolean {
		return (
			this.ownsSettingsUpdate(lifecycle, update) &&
			controller === this.desktopSync &&
			composition === this.composition &&
			pauseGeneration === this.syncPauseGeneration &&
			!this.syncPaused &&
			!this.syncRevoked &&
			this.sessionStatus === "connected"
		);
	}

	/** Confirms that one saved scope transition may start effects outside host suspension. */
	private canRunSettingsScopeTransition(
		lifecycle: number,
		update: number,
		controller: DesktopSyncController,
		composition: PublicationComposition,
		pauseGeneration: number,
	): boolean {
		return (
			this.ownsSettingsScopeTransition(
				lifecycle,
				update,
				controller,
				composition,
				pauseGeneration,
			) && !this.isMobileSuspended()
		);
	}

	/** Resumes a scope transition only after a suspended mobile host becomes visible. */
	private resumeSettingsScopeAfterVisibility(): Promise<void> {
		const pending = this.pendingSettingsScopeResume;
		if (!pending || this.isMobileSuspended()) return Promise.resolve();
		return this.serializeSyncEffect(async () => {
			if (
				this.pendingSettingsScopeResume !== pending ||
				this.isMobileSuspended()
			)
				return;
			this.pendingSettingsScopeResume = null;
			if (
				!this.canRunSettingsScopeTransition(
					pending.lifecycle,
					pending.update,
					pending.controller,
					pending.composition,
					pending.pauseGeneration,
				)
			)
				return;
			await this.resumeControllerIfOwned(
				pending.controller,
				pending.composition,
				true,
			);
		});
	}

	/**
	 * Saves only shared non-secret settings.
	 * Device consent and the device name never enter data.json. An old shared device name is written back unchanged.
	 */
	private saveSharedSettings(
		next: Partial<Omit<VaultwireSettings, "settingsSync" | "deviceName">>,
	): Promise<void> {
		const {
			settingsSync: _localPolicy,
			deviceName: _localName,
			...shared
		} = this.settingsValue;
		return this.saveData({
			...shared,
			...(this.legacySharedDeviceName === null
				? {}
				: { deviceName: this.legacySharedDeviceName }),
			...next,
		});
	}

	/** Clears the durable duty only after full hydration completes under the same effect owner. */
	private async hydrateSettingsScope(
		composition: PublicationComposition,
		isCurrent: () => boolean,
	): Promise<boolean> {
		if (!this.settingsHydrationPending) return true;
		if (!isCurrent()) return false;
		const journal = this.journal;
		if (!journal) throw new Error("Device journal is unavailable");
		// An old-scope checkpoint can omit rows that the expanded scope now admits.
		await journal.setReconciliationCheckpoint(null);
		if (!isCurrent()) return false;
		await composition.reconciliation.reconcile();
		if (!isCurrent()) return false;
		if (journal.snapshot().reconciliation !== null) {
			// Sent retries can resolve manifest blockers. Queued work must wait for hydration.
			await composition.publication.flush({ sentOnly: true });
			return false;
		}
		await saveSettingsSyncConfiguration(this.app, {
			policy: { ...this.settingsValue.settingsSync },
			hydrationPending: false,
		});
		if (!isCurrent()) return false;
		this.settingsHydrationPending = false;
		return true;
	}

	/** Settles scope changes under lifecycle ownership before new effects or resume. */
	private changeSettingsSyncPolicy(
		lifecycle: number,
		policy: SettingsSyncPolicy,
	): Promise<void> {
		const update = ++this.settingsUpdateGeneration;
		this.pendingSettingsScopeResume = null;
		const save = this.settingsSaveTail.then(() =>
			this.serializeSyncEffect(async () => {
				if (!this.ownsSettingsUpdate(lifecycle, update))
					throw new Error("Settings sync policy update is stale");
				const controller = this.desktopSync;
				const composition = this.composition;
				const pauseGeneration = this.syncPauseGeneration;
				const shouldResume =
					controller !== null &&
					composition !== null &&
					this.canRunSettingsScopeTransition(
						lifecycle,
						update,
						controller,
						composition,
						pauseGeneration,
					);
				if (shouldResume) controller.pause();
				try {
					await controller?.waitForIdle();
					if (!this.ownsSettingsUpdate(lifecycle, update))
						throw new Error("Settings sync policy update is stale");
					const current = this.settingsValue.settingsSync;
					const expands =
						policy.enabled &&
						((!current.enabled &&
							(policy.appearance || policy.core || policy.communityPlugins)) ||
							(policy.appearance && !current.appearance) ||
							(policy.core && !current.core) ||
							(policy.communityPlugins && !current.communityPlugins));
					const hydrationPending = this.settingsHydrationPending || expands;
					await saveSettingsSyncConfiguration(this.app, {
						policy: { ...policy },
						hydrationPending,
					});
					this.settingsHydrationPending = hydrationPending;
				} catch (error) {
					if (
						shouldResume &&
						controller &&
						composition &&
						this.canRunSettingsScopeTransition(
							lifecycle,
							update,
							controller,
							composition,
							pauseGeneration,
						)
					)
						await this.resumeControllerIfOwned(controller, composition, true);
					throw error;
				}
				if (!this.ownsSettingsUpdate(lifecycle, update))
					throw new Error("Settings sync policy update is stale");
				Object.assign(this.settingsValue.settingsSync, policy);
				this.vaultSummary = null;
				if (
					shouldResume &&
					controller &&
					composition &&
					this.canRunSettingsScopeTransition(
						lifecycle,
						update,
						controller,
						composition,
						pauseGeneration,
					)
				) {
					try {
						const hydrated = await this.hydrateSettingsScope(composition, () =>
							this.canRunSettingsScopeTransition(
								lifecycle,
								update,
								controller,
								composition,
								pauseGeneration,
							),
						);
						if (
							hydrated &&
							this.canRunSettingsScopeTransition(
								lifecycle,
								update,
								controller,
								composition,
								pauseGeneration,
							)
						)
							await composition.publication.scan();
						if (
							hydrated &&
							this.canRunSettingsScopeTransition(
								lifecycle,
								update,
								controller,
								composition,
								pauseGeneration,
							)
						)
							await composition.publication.flush();
					} catch (error) {
						this.reportSyncFailure(error);
					}
				}
				if (shouldResume && controller && composition) {
					if (
						this.canRunSettingsScopeTransition(
							lifecycle,
							update,
							controller,
							composition,
							pauseGeneration,
						)
					)
						await this.resumeControllerIfOwned(controller, composition, true);
					else if (
						this.ownsSettingsScopeTransition(
							lifecycle,
							update,
							controller,
							composition,
							pauseGeneration,
						) &&
						this.isMobileSuspended()
					)
						this.pendingSettingsScopeResume = {
							lifecycle,
							update,
							controller,
							composition,
							pauseGeneration,
						};
				}
				this.settingsTab?.refreshStatus();
			}),
		);
		this.settingsSaveTail = save.then(
			() => undefined,
			() => undefined,
		);
		return save;
	}

	/** Saves the mode change and rejects exit while captured event work remains. */
	private changeCoexistenceMode(
		lifecycle: number,
		enabled: boolean,
	): Promise<void> {
		const update = ++this.settingsUpdateGeneration;
		const save = this.settingsSaveTail.then(async () => {
			if (!this.ownsSettingsUpdate(lifecycle, update))
				throw new Error("Coexistence setting update is stale");
			if (
				!enabled &&
				(this.journal?.snapshot().coexistence_confirmations.length ||
					this.desktopSync?.isBusy)
			)
				throw new Error("Resolve pending coexistence work before exit");
			await this.saveSharedSettings({ coexistenceMode: enabled });
			if (!this.ownsSettingsUpdate(lifecycle, update))
				throw new Error("Coexistence setting update is stale");
			this.settingsValue.coexistenceMode = enabled;
			this.settingsTab?.refreshStatus();
		});
		this.settingsSaveTail = save.then(
			() => undefined,
			() => undefined,
		);
		return save;
	}

	/** Creates a candidate controller without replacing the active session before validation. */
	private buildSession(serverUrl: string): DeviceSession {
		if (!this.credentials || !this.journal)
			throw new Error("Device enrollment is not available");
		const journal = this.journal;
		return new DeviceSession(serverUrl, {
			transport: new ObsidianOAuthTransport(),
			credentials: this.credentials,
			getDeviceName: () => this.settingsValue.deviceName,
			getClientId: () => journal.snapshot().client_id ?? null,
			openBrowser: (url) => {
				try {
					window.open(url, "_blank", "noopener,noreferrer");
				} catch {
					// The settings link remains available if the host blocks this call.
				}
			},
			setClientId: (clientId, isCurrent) => {
				if (!this.journal) throw new Error("Device journal is unavailable");
				return journal.setClientId(clientId, isCurrent);
			},
			statusChanged: (status) => {
				this.sessionStatus = status;
				if (status === "connected") {
					this.syncRevoked = false;
					if (this.sessionRestoreComplete) {
						if (!this.desktopSync) this.startSync();
						else if (!this.syncPaused)
							this.runSyncAction(() => this.resumeSync());
					}
				}
				this.settingsTab?.refreshStatus();
			},
		});
	}

	/** Creates one retained controller and starts recovery only when sync is not paused. */
	private startSync(): void {
		if (this.desktopSync || !this.journal || !this.session) return;
		this.publicationEventAuthority ??= new PublicationEventAuthority(
			this.journal,
		);
		this.composition = this.createSyncComposition();
		this.coexistence = new CoexistenceController(
			this.journal,
			new ObsidianTextVault(
				this.app.vault,
				() => this.settingsValue.settingsSync,
			),
			() => this.settingsValue.coexistenceMode,
			Date.now,
			this.coexistenceEffectFence ?? undefined,
			this.settingsValue.settingsSync,
		);
		/** Stops all sync effects while owner confirmation remains durable. */
		const runCycle = async (): Promise<void> => {
			this.syncActive = true;
			this.settingsTab?.refreshStatus();
			try {
				const composition = this.composition;
				if (
					!composition ||
					this.isMobileSuspended() ||
					this.isCoexistenceEffectBlocked()
				)
					return;
				if (!this.vaultSummary) {
					this.vaultSummary = await composition.readVaultSummary();
					if (this.isMobileSuspended() || this.isCoexistenceEffectBlocked())
						return;
				}
				const hydrated = await this.hydrateSettingsScope(
					composition,
					() =>
						this.composition === composition &&
						!this.syncPaused &&
						!this.syncRevoked &&
						this.sessionStatus === "connected" &&
						!this.isMobileSuspended() &&
						!this.isCoexistenceEffectBlocked(),
				);
				if (!hydrated) return;
				await composition.reconciliation.resume();
				if (this.isMobileSuspended() || this.isCoexistenceEffectBlocked())
					return;
				if (this.journal?.snapshot().epoch === undefined) {
					await composition.reconciliation.enroll();
					if (this.isMobileSuspended() || this.isCoexistenceEffectBlocked())
						return;
				}
				await composition.publication.scan();
				if (this.isMobileSuspended() || this.isCoexistenceEffectBlocked())
					return;
				await composition.publication.flush();
				if (this.isMobileSuspended() || this.isCoexistenceEffectBlocked())
					return;
				await composition.reconciliation.replay();
				if (this.isMobileSuspended() || this.isCoexistenceEffectBlocked())
					return;
				const summary = await composition.readVaultSummary();
				if (
					this.composition !== composition ||
					this.syncPaused ||
					this.syncRevoked ||
					this.isMobileSuspended() ||
					this.isCoexistenceEffectBlocked()
				)
					return;
				this.vaultSummary = summary;
				this.syncFailure = null;
				this.lastSuccessAt = new Date(Date.now()).toISOString();
			} catch (error) {
				if (error instanceof CoexistenceEffectBlockedError) return;
				this.reportSyncFailure(error);
				throw error;
			} finally {
				this.syncActive = false;
				this.settingsTab?.refreshStatus();
			}
		};
		this.desktopSync = new DesktopSyncController({
			cycle: runCycle,
			isEffectBlocked: () => this.isCoexistenceEffectBlocked(),
			onCaptureEvent: (event) =>
				this.coexistence?.observe(event) ?? Promise.resolve(false),
			onEventReceived: (event, originProof) =>
				this.publicationEventAuthority?.record(
					event,
					originProof,
					this.settingsValue.settingsSync,
				),
			onEventSettled: (event) => this.publicationEventAuthority?.settle(event),
			settingsPolicy: this.settingsValue.settingsSync,
			onEvent: async (event) => {
				const composition = this.composition;
				if (!composition) throw new Error("Sync composition is unavailable");
				const hydrated = await this.hydrateSettingsScope(
					composition,
					() =>
						this.composition === composition &&
						!this.syncPaused &&
						!this.syncRevoked &&
						this.sessionStatus === "connected" &&
						!this.isMobileSuspended() &&
						!this.isCoexistenceEffectBlocked(),
				);
				if (!hydrated) throw new Error("Settings hydration waits for recovery");
				await composition.publication.observe(event);
			},
			host: {
				setTimeout: (callback, delay) => window.setTimeout(callback, delay),
				clearTimeout: (handle) => window.clearTimeout(handle),
				setInterval: (callback, delay) => window.setInterval(callback, delay),
				clearInterval: (handle) => window.clearInterval(handle),
				isVisible: () =>
					document.visibilityState === "visible" && document.hasFocus(),
				isSuspended: () => this.isMobileSuspended(),
			},
			onError: (error) => this.reportSyncFailure(error),
			onStateChanged: () => this.settingsTab?.refreshStatus(),
		});
		this.vaultEvents = new VaultEventAdapter(
			this.app.vault,
			{
				observe: async (event, originProof) => {
					if (originProof)
						this.coexistence?.registerOriginProof(event, originProof);
					await this.desktopSync?.observe(event, originProof);
				},
			},
			(error) => this.reportSyncFailure(error),
			this.settingsValue.settingsSync,
		);
		this.visibilityHandler = () => {
			this.runSyncAction(async () => {
				await this.desktopSync?.visibilityChanged();
				await this.resumeSettingsScopeAfterVisibility();
			});
		};
		document.addEventListener("visibilitychange", this.visibilityHandler);
		window.addEventListener("focus", this.visibilityHandler);
		window.addEventListener("blur", this.visibilityHandler);
		if (this.syncPaused) this.desktopSync.pause();
		else
			this.runSyncAction(() => this.desktopSync?.start() ?? Promise.resolve());
	}

	/** Reports automatic suspension for hidden mobile documents, not desktop focus loss. */
	private isMobileSuspended(): boolean {
		return Platform.isMobile && document.visibilityState !== "visible";
	}

	/** Creates one publication and apply composition with the supplied device label. */
	private createSyncComposition(
		deviceName = this.settingsValue.deviceName,
	): PublicationComposition {
		if (!this.session || !this.journal)
			throw new Error("Sync session is unavailable");
		return createPublication(
			this.settingsValue.serverUrl,
			this.session,
			this.journal,
			this.app.vault,
			deviceName,
			{
				now: Date.now,
				registerEvents: false,
				onEventError: (error) => this.reportSyncFailure(error),
				onDeleteResponseDiagnostic: (diagnostic) => {
					this.deleteResponseDiagnostic = diagnostic;
					this.settingsTab?.refreshStatus();
				},
				onRevoked: () => {
					this.runSyncAction(() => this.handleRevocation());
				},
				isEffectBlocked: () => this.isCoexistenceEffectBlocked(),
				settingsPolicy: this.settingsValue.settingsSync,
				eventAuthority: this.publicationEventAuthority ?? undefined,
				onConflictCopy: (path) =>
					this.notice(`Vaultwire kept your version as ${path}`),
			},
		);
	}

	/** Fences and settles old lifecycle work before a server or session replacement. */
	private async stopSync(): Promise<void> {
		const controller = this.releaseSyncOwners();
		await controller?.waitForIdle();
		if (controller === this.desktopSync) this.desktopSync = null;
	}

	/** Waits for composition changes before it resumes the retained event owner. */
	private async resumeSync(): Promise<void> {
		const pauseGeneration = this.syncPauseGeneration;
		await this.serializeSyncEffect(async () => {
			const controller = this.desktopSync;
			if (!controller || !this.session || this.syncRevoked) return;
			await controller.waitForIdle();
			if (
				controller !== this.desktopSync ||
				this.sessionStatus !== "connected" ||
				pauseGeneration !== this.syncPauseGeneration
			)
				return;
			await this.persistSyncPaused(false, pauseGeneration);
			if (pauseGeneration !== this.syncPauseGeneration) return;
			if (!this.composition) this.composition = this.createSyncComposition();
			this.vaultSummary = null;
			this.syncPaused = false;
			try {
				await controller.resume();
			} catch (error) {
				this.reportSyncFailure(error);
			}
			this.settingsTab?.refreshStatus();
		});
	}

	/** Closes effect owners immediately after a confirmed revocation, preserving journal state. */
	private async handleRevocation(): Promise<void> {
		this.syncRevoked = true;
		const controller = this.releaseSyncOwners();
		this.settingsTab?.refreshStatus();
		await controller?.waitForIdle();
		if (controller === this.desktopSync) this.desktopSync = null;
		if (!this.syncRevoked && this.sessionStatus === "connected")
			this.startSync();
	}

	/** Closes timer, event, and application owners before any session replacement. */
	private releaseSyncOwners(): DesktopSyncController | null {
		this.pendingSettingsScopeResume = null;
		const controller = this.desktopSync;
		controller?.close();
		this.publicationEventAuthority?.clear();
		this.publicationEventAuthority = null;
		this.vaultEvents?.dispose();
		if (this.visibilityHandler) {
			document.removeEventListener("visibilitychange", this.visibilityHandler);
			window.removeEventListener("focus", this.visibilityHandler);
			window.removeEventListener("blur", this.visibilityHandler);
		}
		this.visibilityHandler = null;
		this.composition?.dispose();
		this.vaultEvents = null;
		this.coexistence = null;
		this.composition = null;
		this.vaultSummary = null;
		return controller;
	}

	/** Accepts one decoded, validated note target and supersedes any older request. */
	private requestOpenTarget(params: ObsidianProtocolData): void {
		this.cancelOpenRequest();
		if (
			params.action !== OBSIDIAN_OPEN_ACTION ||
			Object.keys(params).some((key) => key !== "action" && key !== "file") ||
			typeof params.file !== "string"
		) {
			this.notice("Vaultwire could not open this note link");
			return;
		}
		const parsedPath = PathSchema.safeParse(params.file);
		if (!parsedPath.success || this.isVaultConfigurationPath(parsedPath.data)) {
			this.notice("Vaultwire could not open this note link");
			return;
		}
		const request = ++this.openRequestGeneration;
		this.pendingOpenPath = parsedPath.data;
		const lifecycle = this.lifecycleGeneration;
		const timeout = globalThis.setTimeout(() => {
			if (request !== this.openRequestGeneration) return;
			this.cancelOpenRequest();
			if (lifecycle === this.lifecycleGeneration)
				this.notice("Vaultwire could not find the note after sync");
		}, 30_000);
		this.pendingOpenCleanup = () => globalThis.clearTimeout(timeout);
		this.advanceOpenRequest(request);
	}

	/** Waits for workspace and session readiness before one exact-target sync request. */
	private advanceOpenRequest(request: number): void {
		const path = this.pendingOpenPath;
		if (!path || request !== this.openRequestGeneration || !this.workspaceReady)
			return;
		if (this.openPendingFile(path, request)) return;
		if (!this.sessionRestoreComplete) return;
		if (
			this.syncPaused ||
			this.sessionStatus !== "connected" ||
			!this.desktopSync
		) {
			this.cancelOpenRequest();
			this.notice("Vaultwire cannot sync this note now");
			return;
		}
		/** Rechecks only this request's exact path after a vault write event. */
		const watch = () => this.openPendingFile(path, request);
		const refs: EventRef[] = [
			this.app.vault.on("create", watch),
			this.app.vault.on("modify", watch),
			this.app.vault.on("rename", watch),
		];
		const priorCleanup = this.pendingOpenCleanup;
		this.pendingOpenCleanup = () => {
			priorCleanup?.();
			for (const ref of refs) this.app.vault.offref(ref);
		};
		if (this.openPendingFile(path, request)) return;
		const lifecycle = this.lifecycleGeneration;
		this.runSyncAction(async () => {
			const controller = this.desktopSync;
			if (
				request !== this.openRequestGeneration ||
				lifecycle !== this.lifecycleGeneration ||
				this.syncPaused ||
				controller === null
			)
				return;
			await controller.syncNow();
			if (
				request !== this.openRequestGeneration ||
				lifecycle !== this.lifecycleGeneration ||
				this.syncPaused ||
				controller !== this.desktopSync
			)
				return;
			this.openPendingFile(path, request);
		});
	}

	/** Opens only the requested indexed file and settles its watcher once. */
	private openPendingFile(path: string, request: number): boolean {
		if (request !== this.openRequestGeneration || this.pendingOpenPath !== path)
			return false;
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return false;
		const lifecycle = this.lifecycleGeneration;
		this.pendingOpenPath = null;
		this.pendingOpenCleanup?.();
		this.pendingOpenCleanup = null;
		try {
			void this.app.workspace
				.getLeaf(false)
				.openFile(file)
				.then(() => {
					if (
						lifecycle === this.lifecycleGeneration &&
						request === this.openRequestGeneration
					)
						this.notice("Vaultwire opened the requested note");
				})
				.catch(() => {
					if (
						lifecycle === this.lifecycleGeneration &&
						request === this.openRequestGeneration
					)
						this.notice("Vaultwire could not open the requested note");
				});
		} catch {
			if (
				lifecycle === this.lifecycleGeneration &&
				request === this.openRequestGeneration
			)
				this.notice("Vaultwire could not open the requested note");
		}
		return true;
	}

	/** Invalidates the current request and removes its timeout and exact-path listeners. */
	private cancelOpenRequest(): void {
		this.openRequestGeneration += 1;
		this.pendingOpenPath = null;
		this.pendingOpenCleanup?.();
		this.pendingOpenCleanup = null;
	}

	/** Identifies the active vault configuration root and descendants by path boundary. */
	private isVaultConfigurationPath(path: string): boolean {
		const configPath = PathSchema.safeParse(this.app.vault.configDir);
		if (!configPath.success) return true;
		const targetKey = pathKey(path);
		const configKey = pathKey(configPath.data);
		return targetKey === configKey || targetKey.startsWith(`${configKey}/`);
	}

	/** Opens only an indexed file outside Obsidian configuration paths. */
	private async openAttentionPath(path: string): Promise<void> {
		const canonicalPath = pathKey(path);
		if (
			canonicalPath === ".obsidian" ||
			canonicalPath.startsWith(".obsidian/")
		) {
			this.notice(`Cannot open configuration path: ${path}`);
			return;
		}
		try {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) {
				this.notice(`Cannot open missing or non-file path: ${path}`);
				return;
			}
			await this.app.workspace.getLeaf(true).openFile(file);
		} catch {
			this.notice(`Could not open path: ${path}`);
		}
	}

	/** Projects only verified journal data and validated feed observations. */
	private syncStatus() {
		if (!this.journal) return null;
		return projectSyncStatus(
			{
				state: this.journal.snapshot(),
				session: this.sessionStatus,
				head: this.composition?.reconciliation.lastHead ?? null,
				persisted: this.journal.attentionReason === null,
				storageFailureStage: this.journal.attentionStage,
				deleteResponseDiagnostic: this.deleteResponseDiagnostic,
				active: this.syncActive || (this.desktopSync?.isBusy ?? false),
				failure: this.syncFailure,
				lastFailureAt: this.lastFailureAt,
				lastSuccessAt: this.lastSuccessAt,
				paused: this.syncPaused,
				revoked: this.syncRevoked,
				coexistenceEnabled: this.settingsValue.coexistenceMode,
			},
			this.vaultSummary,
		);
	}

	/** Reads the shared journal and capture latch before any later effect admission. */
	private isCoexistenceEffectBlocked(): boolean {
		return this.coexistenceEffectFence?.isBlocked() ?? false;
	}

	/** Projects only known transport metadata and records its plugin-session time. */
	private reportSyncFailure(error?: unknown): void {
		let transportClass: SyncFailureDiagnostic["transportClass"] = "other";
		let code: SyncFailureDiagnostic["code"] = null;
		let retryAfterSeconds: string | null = null;
		if (error instanceof SyncTransportError) {
			transportClass =
				error.statusClass === "4xx" || error.statusClass === "5xx"
					? error.statusClass
					: "other";
			code = error.code;
			retryAfterSeconds = error.retryAfter;
		} else if (error instanceof DeviceSessionNetworkError) {
			transportClass = "network";
		}
		this.syncFailure = { transportClass, code, retryAfterSeconds };
		this.lastFailureAt = new Date(Date.now()).toISOString();
		this.settingsTab?.refreshStatus();
	}

	/** Consumes rejected host actions so window and UI callbacks cannot leak rejections. */
	private runSyncAction(action: () => Promise<void>): void {
		try {
			void action().catch((error: unknown) => this.reportSyncFailure(error));
		} catch {
			this.reportSyncFailure();
		}
	}

	/** Lists vault paths that match one scope class only when the owner requests them. */
	private filesByScope(scope: "unsupported" | "excluded"): string[] {
		return this.app.vault
			.getFiles()
			.filter(
				(file) =>
					classifyEnrollmentPath(
						file.path,
						file.stat.size,
						this.settingsValue.settingsSync,
					) === scope,
			)
			.map((file) => file.path);
	}

	/** Displays fixed message templates with approved conflict-copy paths. It never includes raw provider errors or host error details. */
	private notice(message: string): void {
		new Notice(message);
	}

	/**
	 * Returns the owner session of the current service origin, and builds it on first use.
	 * A session of an older origin is closed first, so its token never reaches the new origin.
	 */
	private currentOwnerSession(): OwnerSession {
		if (!this.ownerSessionsAllowed) throw new OwnerSessionUnavailableError();
		const origin = this.settingsValue.serverUrl;
		if (this.ownerSession && this.ownerSessionOrigin === origin)
			return this.ownerSession;
		this.closeOwnerSession();
		const session = new OwnerSession(origin, {
			transport: new ObsidianOAuthTransport(),
			getClientId: () => this.session?.getClientId() ?? null,
			openBrowser: (url) => {
				try {
					window.open(url, "_blank", "noopener,noreferrer");
				} catch {
					// The memory view keeps its approval control if the host blocks this call.
				}
			},
			statusChanged: () => {
				if (this.ownerSession !== session) return;
				for (const panel of this.memoryPanels) void panel.load();
			},
			rememberConsentState: (state, expiresAt) =>
				this.recentOwnerConsents.remember(state, expiresAt),
		});
		this.ownerSession = session;
		this.ownerSessionOrigin = origin;
		return session;
	}

	/**
	 * Drops the owner session, its pending consent and its token. With `server_changed`, each
	 * open memory view says that the server changed and shows the approval control again.
	 */
	private closeOwnerSession(reason?: "server_changed"): void {
		this.ownerSession?.close();
		this.ownerSession = null;
		this.ownerSessionOrigin = null;
		if (reason === "server_changed")
			for (const panel of this.memoryPanels) panel.serverChanged();
	}

	/**
	 * Builds one memory view with its own panel. The panel status reads the owner session of the
	 * current origin only. Closing the last memory view drops the owner session.
	 */
	private createMemoryView(leaf: WorkspaceLeaf): MemoryView {
		const panel = new MemoryPanel({
			session: {
				status: () =>
					this.ownerSession &&
					this.ownerSessionOrigin === this.settingsValue.serverUrl
						? this.ownerSession.status()
						: "signed_out",
				approve: () => this.currentOwnerSession().approve(),
			},
			api: new OwnerMemoryClient((path, options) =>
				this.currentOwnerSession().request(path, options),
			),
			confirm: (request) => confirmInModal(this.app, request),
		});
		this.memoryPanels.add(panel);
		return new MemoryView(leaf, panel, () => {
			this.memoryPanels.delete(panel);
			if (this.memoryPanels.size === 0) this.closeOwnerSession();
		});
	}

	/** Shows the memory view, in the right sidebar when no memory view is open yet. */
	private async openMemoryView(): Promise<void> {
		const workspace = this.app.workspace;
		const existing = workspace.getLeavesOfType(MEMORY_VIEW_TYPE)[0];
		if (existing) {
			await workspace.revealLeaf(existing);
			return;
		}
		const leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
		await leaf.setViewState({ type: MEMORY_VIEW_TYPE, active: true });
		await workspace.revealLeaf(leaf);
	}
}
