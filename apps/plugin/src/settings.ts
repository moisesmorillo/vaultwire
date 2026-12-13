import type {
	DeviceSession,
	DeviceSessionStatus,
} from "@plugin/auth/device-session";
import { sanitizeDeviceName } from "@plugin/device-name";
import type { CredentialStorage } from "@plugin/infrastructure/credential-storage";
import { PluginSettingTab, Setting } from "@plugin/obsidian-api";
import { type SyncStatusActions, SyncStatusPanel } from "@plugin/status-panel";
import type { SettingsSyncPolicy } from "@plugin/sync/enrollment-scope";
import type { SyncStatusProjection } from "@plugin/sync/sync-status";
import { type App, Platform, type Plugin, type TextComponent } from "obsidian";

/** API path that the plugin adds to the stored service origin for each request. */
const API_PATH = "/v1";

/** User settings for the enrollment endpoint and this device. */
export interface VaultwireSettings {
	/** Canonical HTTPS service origin, without a path. The OAuth resource is this origin. */
	serverUrl: string;
	/**
	 * Device-local name. It is the OAuth client name at registration and the label in conflict copies.
	 * It is stored in vault local storage, never in data.json.
	 */
	deviceName: string;
	/** Explicit F4 switch; absent old settings values default to false. */
	coexistenceMode: boolean;
	/** Device-local settings category scope; the master gate defaults off. */
	settingsSync: SettingsSyncPolicy;
}

/**
 * Turns Server URL input into the service origin candidate.
 * It trims the value and removes trailing slashes, then one trailing "/v1", then trailing slashes again.
 * Other paths stay, so the origin validation of the caller rejects them.
 */
export function normalizeServerUrlInput(value: string): string {
	const withoutSlash = value.trim().replace(/\/+$/, "");
	const withoutApiPath = withoutSlash.endsWith(API_PATH)
		? withoutSlash.slice(0, -API_PATH.length)
		: withoutSlash;
	return withoutApiPath.replace(/\/+$/, "");
}

/** Returns the URL that the Server URL field shows: the origin plus "/v1". */
function serverUrlDisplay(origin: string): string {
	return `${origin}${API_PATH}`;
}

/** Settings page for enrollment controls and safe connection status. */
export class VaultwireSettingTab extends PluginSettingTab {
	/** Current safe status element, or null before the settings page renders. */
	private statusElement: HTMLElement | null = null;
	private syncElement: HTMLElement | null = null;
	private authorizationElement: HTMLAnchorElement | null = null;
	private connectionMessage: HTMLElement | null = null;
	private hasPendingInstructions = false;
	private settingsGeneration = 0;
	private connectionActionGeneration = 0;

	/** Binds non-secret settings and controller access to the plugin settings host. */
	constructor(
		app: App,
		plugin: Plugin,
		private readonly settings: VaultwireSettings,
		private readonly getSession: () => DeviceSession,
		private readonly credentials: CredentialStorage,
		private readonly onServerUrlChange: (url: string) => Promise<void>,
		private readonly onDeviceNameChange: (name: string) => Promise<void>,
		private readonly onCoexistenceModeChange: (
			enabled: boolean,
		) => Promise<void>,
		private readonly getStatus: () => DeviceSessionStatus,
		private readonly syncProjection?: () => SyncStatusProjection | null,
		private readonly syncActions?: SyncStatusActions,
		private readonly onSettingsSyncPolicyChange: (
			policy: SettingsSyncPolicy,
		) => Promise<void> = async () => undefined,
		private readonly openMemoryPanel?: () => void,
	) {
		super(app, plugin);
	}

	/** Renders one labelled server setting, enrollment action, cancellation, and safe state. */
	display(): void {
		const { containerEl } = this;
		this.settingsGeneration += 1;
		containerEl.empty();
		this.authorizationElement = null;
		containerEl.createEl("h2", { text: "Vaultwire" });
		new Setting(containerEl)
			.setName("Server URL")
			.setDesc(
				"HTTPS service URL that ends with /v1. Vaultwire saves the origin and adds /v1 to each request.",
			)
			.addText((text) => {
				text
					.setPlaceholder(serverUrlDisplay("https://vaultwire.mmorillo.dev"))
					.setValue(serverUrlDisplay(this.settings.serverUrl));
				text.inputEl.addEventListener("blur", async () => {
					const nextUrl = normalizeServerUrlInput(text.getValue());
					if (!nextUrl || nextUrl === this.settings.serverUrl) {
						text.setValue(serverUrlDisplay(this.settings.serverUrl));
						return;
					}
					try {
						await this.onServerUrlChange(nextUrl);
						this.settings.serverUrl = nextUrl;
					} catch {
						// The previous origin stays. The field shows it again below.
					}
					text.setValue(serverUrlDisplay(this.settings.serverUrl));
				});
			});
		this.renderDeviceNameControl(containerEl);
		new Setting(containerEl)
			.setName("Coexistence mode")
			.setDesc("Require confirmation before local deletes and renames.")
			.addToggle((toggle) => {
				toggle.setValue(this.settings.coexistenceMode);
				toggle.onChange(async (enabled) => {
					try {
						await this.onCoexistenceModeChange(enabled);
						this.settings.coexistenceMode = enabled;
					} catch {
						toggle.setValue(this.settings.coexistenceMode);
					}
				});
			});
		new Setting(containerEl)
			.setName("Device connection")
			.setDesc("Connect this Obsidian device with browser authorization.")
			.addButton((button) =>
				button
					.setButtonText("Connect")
					.onClick(() => this.startConnection(button)),
			)
			.addButton((button) =>
				button
					.setButtonText("Cancel")
					.onClick(() => this.getSession().cancel()),
			);
		this.renderSettingsSyncControls(containerEl);
		this.statusElement = containerEl.createEl("p", {
			text: `Status: ${this.getStatus()}`,
		});
		this.connectionMessage = containerEl.createEl("p", { text: "" });
		const pendingUrl = this.getSession().getAuthorizationUrl();
		if (pendingUrl) {
			this.renderAuthorizationControl(pendingUrl);
			this.showAuthorizationInstructions();
		}
		this.syncElement = containerEl.createEl("div", {
			cls: "vaultwire-sync-status",
		});
		this.renderSyncStatus();
		if (this.credentials.warning)
			containerEl.createEl("p", { text: this.credentials.warning });
		const openMemoryPanel = this.openMemoryPanel;
		if (openMemoryPanel)
			new Setting(containerEl)
				.setName("Memory")
				.setDesc(
					"Review agent memory projects, grants and the semantic budget. Needs a connected device and an owner approval.",
				)
				.addButton((button) =>
					button.setButtonText("Open memory panel").onClick(openMemoryPanel),
				);
	}

	/**
	 * Renders the device name read-only, with an "Edit name" action that enables the field.
	 * A blur while the field is read-only does nothing. A blur after Edit name saves a sanitized name.
	 * After the save, or after a failure, the field shows the saved name and is read-only again.
	 */
	private renderDeviceNameControl(containerEl: HTMLElement): void {
		let editing = false;
		let field: TextComponent | null = null;
		new Setting(containerEl)
			.setName("Device name")
			.setDesc(
				"Name of this device in the owner console and in conflict copies. Vaultwire computes it once on this device.",
			)
			.addText((text) => {
				field = text;
				text.setValue(this.settings.deviceName).setDisabled(true);
				text.inputEl.addEventListener("blur", async () => {
					if (!editing) return;
					editing = false;
					const nextName = sanitizeDeviceName(text.getValue());
					if (nextName && nextName !== this.settings.deviceName) {
						try {
							await this.onDeviceNameChange(nextName);
							this.settings.deviceName = nextName;
						} catch {
							// The previous name stays. The field shows it again below.
						}
					}
					text.setValue(this.settings.deviceName).setDisabled(true);
				});
			})
			.addButton((button) =>
				button.setButtonText("Edit name").onClick(() => {
					if (!field) return;
					editing = true;
					field.setDisabled(false);
					field.inputEl.focus();
				}),
			);
	}

	/** Renders the master opt-in and category switches with persisted failure rollback. */
	private renderSettingsSyncControls(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName("Sync settings categories")
			.setDesc(
				"Every device must opt in. Reload Obsidian after settings sync changes.",
			)
			.addToggle((toggle) => {
				toggle.setValue(this.settings.settingsSync.enabled);
				toggle.onChange(async (enabled) => {
					const next = { ...this.settings.settingsSync, enabled };
					try {
						await this.onSettingsSyncPolicyChange(next);
						Object.assign(this.settings.settingsSync, next);
						this.settingsGeneration += 1;
						this.display();
					} catch {
						toggle.setValue(this.settings.settingsSync.enabled);
					}
				});
			});
		this.renderSettingsCategory(containerEl, "Appearance", "appearance");
		this.renderSettingsCategory(containerEl, "Core", "core");
		this.renderSettingsCategory(
			containerEl,
			"Community plugins",
			"communityPlugins",
		);
	}

	/** Persists one category switch and keeps subcategory controls inert behind the master gate. */
	private renderSettingsCategory(
		containerEl: HTMLElement,
		name: string,
		category: keyof Omit<SettingsSyncPolicy, "enabled">,
	): void {
		new Setting(containerEl)
			.setName(name)
			.setDesc("Sync this category only while Sync settings categories is on.")
			.addToggle((toggle) => {
				toggle.setValue(this.settings.settingsSync[category]);
				toggle.setDisabled(!this.settings.settingsSync.enabled);
				toggle.onChange(async (enabled) => {
					const next = { ...this.settings.settingsSync, [category]: enabled };
					try {
						await this.onSettingsSyncPolicyChange(next);
						Object.assign(this.settings.settingsSync, next);
					} catch {
						toggle.setValue(this.settings.settingsSync[category]);
					}
				});
			});
	}

	/** Starts authorization from settings or status controls with one stale-result fence and safe errors. */
	async startConnection(button?: {
		/** Disables the initiating control until this action settles. */
		setDisabled(disabled: boolean): void;
	}): Promise<void> {
		const viewGeneration = this.settingsGeneration;
		const actionGeneration = ++this.connectionActionGeneration;
		const session = this.getSession();
		this.authorizationElement?.remove();
		this.authorizationElement = null;
		this.connectionMessage?.setText("");
		this.hasPendingInstructions = false;
		button?.setDisabled(true);
		try {
			await session.connect();
			if (
				!this.isCurrentConnectionAction(
					viewGeneration,
					actionGeneration,
					session,
				)
			)
				return;
			const url = session.getAuthorizationUrl();
			if (url) {
				this.renderAuthorizationControl(url);
				this.showAuthorizationInstructions();
			}
		} catch {
			if (
				this.isCurrentConnectionAction(
					viewGeneration,
					actionGeneration,
					session,
				)
			) {
				this.hasPendingInstructions = false;
				this.connectionMessage?.setText("Could not start device authorization");
			}
		} finally {
			if (
				this.isCurrentConnectionAction(
					viewGeneration,
					actionGeneration,
					session,
				)
			)
				button?.setDisabled(false);
		}
	}

	/** Updates the visible status with a fixed enum value and no OAuth response data. */
	refreshStatus(): void {
		this.statusElement?.setText(`Status: ${this.getStatus()}`);
		if (!this.getSession().getAuthorizationUrl()) {
			this.authorizationElement?.remove();
			this.authorizationElement = null;
			if (this.hasPendingInstructions) {
				this.connectionMessage?.setText("");
				this.hasPendingInstructions = false;
			}
		}
		this.renderSyncStatus();
	}

	/** Checks that one async result still owns the current view, action, and session. */
	private isCurrentConnectionAction(
		viewGeneration: number,
		actionGeneration: number,
		session: DeviceSession,
	): boolean {
		return (
			viewGeneration === this.settingsGeneration &&
			actionGeneration === this.connectionActionGeneration &&
			session === this.getSession()
		);
	}

	/** Shows instructions that describe the current live authorization link. */
	private showAuthorizationInstructions(): void {
		this.connectionMessage?.setText(
			Platform.isMobile
				? "Use Open authorization page to continue."
				: "If no browser appears, use Open authorization page.",
		);
		this.hasPendingInstructions = true;
	}

	/** Adds a native link whose click opens the live authorization URL directly. */
	private renderAuthorizationControl(url: string): void {
		this.authorizationElement?.remove();
		const link = this.containerEl.createEl("a", {
			text: "Open authorization page",
		});
		link.href = url;
		link.target = "_blank";
		link.rel = "noopener noreferrer";
		link.addEventListener("click", (event) => {
			if (this.getSession().getAuthorizationUrl() !== url) {
				event.preventDefault();
				link.remove();
				this.authorizationElement = null;
			}
		});
		this.authorizationElement = link;
	}

	/** Refreshes the safe sync projection without exposing transport or credential data. */
	private renderSyncStatus(): void {
		if (!this.syncElement || !this.syncProjection || !this.syncActions) return;
		const projection = this.syncProjection();
		if (projection)
			new SyncStatusPanel(this.syncActions).render(
				this.syncElement,
				projection,
			);
	}
}
