import type {
	DeviceSession,
	DeviceSessionStatus,
} from "@plugin/auth/device-session";
import { sanitizeDeviceName } from "@plugin/device-name";
import {
	readThemePreference,
	saveThemePreference,
} from "@plugin/infrastructure/appearance-storage";
import type { CredentialStorage } from "@plugin/infrastructure/credential-storage";
import { PluginSettingTab, Setting } from "@plugin/obsidian-api";
import { type SyncStatusActions, SyncStatusPanel } from "@plugin/status-panel";
import type { SettingsSyncPolicy } from "@plugin/sync/enrollment-scope";
import type { SyncStatusProjection } from "@plugin/sync/sync-status";
import { createElement, SCOPE_CLASS } from "@plugin/ui/dom";
import { currentPluginText } from "@plugin/ui/locale";
import type { PluginText, TextKey } from "@plugin/ui/texts";
import { isThemeId, THEMES } from "@vaultwire/ui";
import { type App, Platform, type Plugin, type TextComponent } from "obsidian";

/** API path that the plugin adds to the stored service origin for each request. */
const API_PATH = "/v1";

/** Value of the theme control for "Match Obsidian". It is not a theme id. */
const MATCH_OBSIDIAN = "match-obsidian";

/** Attribute of the scope root that selects one theme of the design system. */
const THEME_ATTRIBUTE = "data-vw-theme";

/**
 * Time in milliseconds after a sync action of the owner in which the live region also announces
 * the `syncing` state. Outside it, `syncing` is the work of a background poll.
 */
const OWNER_ACTION_WINDOW_MS = 10_000;

/**
 * Time in milliseconds between two updates of the relative times of the sync panel. A relative
 * text changes at most once a minute, so it is at most this much late.
 */
const CLOCK_INTERVAL_MS = 15_000;

/** One section of the settings tab. Each section has one tab and one panel. */
type SectionId = "connection" | "sync" | "categories";

/** Sections in tab order, with the catalog key of each tab label. */
const SECTIONS: ReadonlyArray<{ id: SectionId; label: TextKey }> = [
	{ id: "connection", label: "tabConnection" },
	{ id: "sync", label: "tabSync" },
	{ id: "categories", label: "tabCategories" },
];

/** Catalog key of the word for each session status. The status values stay English in logic. */
const SESSION_STATUS_TEXT: Record<DeviceSessionStatus, TextKey> = {
	disconnected: "sessionDisconnected",
	connecting: "sessionConnecting",
	connected: "sessionConnected",
	reconnect: "sessionReconnect",
};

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

/**
 * Version of the running plugin, or null when the host gives none. The source is the manifest
 * object that Obsidian gives to the plugin instance, so the text always names the loaded
 * release and the source holds no second copy of the number. A host without a manifest, or with
 * a version that is not a text with content, gives null. Surrounding space is removed.
 */
export function readPluginVersion(plugin: Plugin): string | null {
	const manifest: unknown = (plugin as { manifest?: unknown }).manifest;
	if (typeof manifest !== "object" || manifest === null) return null;
	const version: unknown = (manifest as { version?: unknown }).version;
	if (typeof version !== "string") return null;
	return version.trim() || null;
}

/** The tab button and the panel of one section. */
interface SectionElements {
	tab: HTMLButtonElement;
	panel: HTMLElement;
}

/**
 * Settings page: a status hero, then the sections Connection, Sync and Categories. The setting
 * rows are native Obsidian rows. Every other element is under the `vaultwire-ui` scope, so the
 * shipped stylesheet cannot change Obsidian or another plugin.
 */
export class VaultwireSettingTab extends PluginSettingTab {
	/** Scope root of the current render. It holds the theme attribute. */
	private rootElement: HTMLElement | null = null;
	/** Current safe status element, or null before the settings page renders. */
	private statusElement: HTMLElement | null = null;
	/** Host of the status hero, or null before the settings page renders. */
	private heroElement: HTMLElement | null = null;
	/** Host of the sync detail panel, or null before the settings page renders. */
	private syncElement: HTMLElement | null = null;
	/** Polite live region that announces a change of the sync state. */
	private liveElement: HTMLElement | null = null;
	/** Fixed place of the authorization link, so the link does not move between renders. */
	private authorizationSlot: HTMLElement | null = null;
	private authorizationElement: HTMLAnchorElement | null = null;
	private connectionMessage: HTMLElement | null = null;
	private hasPendingInstructions = false;
	private settingsGeneration = 0;
	private connectionActionGeneration = 0;
	/** Tab and panel of each section of the current render. */
	private sections = new Map<SectionId, SectionElements>();
	/** Section that the owner selected. It survives each status refresh and each full render. */
	private selectedSection: SectionId = "connection";
	/** Theme of this device, or null for "Match Obsidian". */
	private theme: string | null = null;
	/** Texts of the language of the current render. */
	private text: PluginText = currentPluginText();
	/** One panel for the life of the tab, so its open file lists survive a refresh. */
	private statusPanel: SyncStatusPanel | null = null;
	/**
	 * Timer and visibility listener that keep the relative times of the panel current, or null
	 * while no clock runs. See {@link startClock}.
	 */
	private clock: { timer: number; onVisibility: () => void } | null = null;
	/** State that the live region announced last, to announce only a change. Null before the first. */
	private announcedState: SyncStatusProjection["state"] | null = null;
	/**
	 * Time in epoch milliseconds of the last sync action of the owner in the hero, or null.
	 * See {@link OWNER_ACTION_WINDOW_MS}.
	 */
	private ownerActionAt: number | null = null;
	/** Category switches of the current render. The master switch gates them in place. */
	private categoryToggles: Array<{
		/** Sets the inert state of one category switch. */
		setDisabled(disabled: boolean): unknown;
	}> = [];

	/** Binds non-secret settings and controller access to the plugin settings host. */
	constructor(
		app: App,
		private readonly owner: Plugin,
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
	) {
		super(app, owner);
	}

	/**
	 * Renders the complete tab in the Obsidian language and with the theme of this device. The
	 * selected section stays selected. A pending authorization link shows again.
	 */
	display(): void {
		const { containerEl } = this;
		this.settingsGeneration += 1;
		this.text = currentPluginText();
		const { t } = this.text;
		containerEl.empty();
		this.startClock();
		this.authorizationElement = null;
		this.announcedState = null;
		const root = createElement("div", SCOPE_CLASS);
		// The language of the texts lets the page break a long tab label at a syllable.
		root.setAttribute("lang", this.text.locale);
		this.rootElement = root;
		this.applyTheme(readThemePreference(this.app));
		const surface = createElement("div", "vw-plug");
		root.append(surface);
		const head = createElement("div", "vw-plug-head");
		head.append(createElement("h2", "vw-h1 vw-plug-title", "Vaultwire"));
		const version = this.renderVersion();
		if (version) head.append(version);
		surface.append(head);
		this.liveElement = createElement("p", "vw-sr");
		this.liveElement.setAttribute("role", "status");
		this.liveElement.setAttribute("aria-live", "polite");
		this.heroElement = createElement("div", "vw-hero");
		this.heroElement.hidden = true;
		surface.append(this.liveElement, this.heroElement);
		if (this.credentials.warning)
			surface.append(
				createElement(
					"p",
					"vw-notice vw-notice--warning",
					t("credentialWarning"),
				),
			);
		const panels = this.renderSections(surface);
		new Setting(panels.connection)
			.setName(t("serverUrlName"))
			.setDesc(t("serverUrlDesc"))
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
		this.renderDeviceNameControl(panels.connection);
		new Setting(panels.sync)
			.setName(t("coexistenceName"))
			.setDesc(t("coexistenceDesc"))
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
		new Setting(panels.connection)
			.setName(t("connectionName"))
			.setDesc(t("connectionDesc"))
			.addButton((button) =>
				button
					.setButtonText(t("connect"))
					.onClick(() => this.startConnection(button)),
			)
			.addButton((button) =>
				button
					.setButtonText(t("cancel"))
					.onClick(() => this.getSession().cancel()),
			);
		this.renderSettingsSyncControls(panels.categories);
		this.renderConnectionState(panels.connection);
		this.renderThemeControl(panels.connection);
		this.syncElement = createElement("div", "vaultwire-sync-status");
		panels.sync.append(this.syncElement);
		containerEl.append(root);
		const pendingUrl = this.getSession().getAuthorizationUrl();
		if (pendingUrl) {
			this.renderAuthorizationControl(pendingUrl);
			this.showAuthorizationInstructions();
		}
		this.renderSyncStatus();
	}

	/**
	 * Makes the version text for the title line, or null when the plugin has no version. The
	 * element is plain text that the owner can select and copy. The eye gets the short form,
	 * for example "v1.8.1". A screen reader gets the full name in the language of the render,
	 * for example "Version 1.8.1", and not the short form.
	 */
	private renderVersion(): HTMLElement | null {
		const version = readPluginVersion(this.owner);
		if (version === null) return null;
		const element = createElement("span", "vw-version");
		const visible = createElement("span", "", `v${version}`);
		visible.setAttribute("aria-hidden", "true");
		element.append(
			visible,
			createElement("span", "vw-sr", this.text.t("versionLabel", { version })),
		);
		return element;
	}

	/**
	 * Renders the tab list and one panel for each section, and returns the panels. The tab list
	 * follows the keyboard pattern for tabs: Left, Right, Home and End move the selection.
	 */
	private renderSections(surface: HTMLElement): Record<SectionId, HTMLElement> {
		const { t } = this.text;
		const tabList = createElement("div", "vw-tabs");
		tabList.setAttribute("role", "tablist");
		tabList.setAttribute("aria-label", t("tabsLabel"));
		surface.append(tabList);
		this.sections = new Map();
		for (const { id, label } of SECTIONS) {
			const tab = createElement("button", "vw-tab", t(label));
			tab.type = "button";
			tab.id = `vaultwire-tab-${id}`;
			tab.setAttribute("role", "tab");
			tab.setAttribute("aria-controls", `vaultwire-panel-${id}`);
			tab.addEventListener("click", () => this.selectSection(id));
			tab.addEventListener("keydown", (event) => this.moveSection(id, event));
			const panel = createElement("div", "vw-tabpanel");
			panel.id = `vaultwire-panel-${id}`;
			panel.setAttribute("role", "tabpanel");
			panel.setAttribute("aria-labelledby", tab.id);
			tabList.append(tab);
			this.sections.set(id, { tab, panel });
		}
		for (const { panel } of this.sections.values()) surface.append(panel);
		this.selectSection(this.selectedSection);
		return {
			connection: this.requirePanel("connection"),
			sync: this.requirePanel("sync"),
			categories: this.requirePanel("categories"),
		};
	}

	/** Returns the panel of one section. Throws when the tab did not render, which is a defect. */
	private requirePanel(id: SectionId): HTMLElement {
		const section = this.sections.get(id);
		if (!section) throw new Error(`Settings section was not rendered: ${id}`);
		return section.panel;
	}

	/**
	 * Shows one section and hides the others. Only the selected tab is in the Tab key order.
	 * `focus` moves the keyboard focus to the selected tab, for arrow-key use.
	 */
	private selectSection(id: SectionId, focus = false): void {
		this.selectedSection = id;
		for (const [sectionId, { tab, panel }] of this.sections) {
			const selected = sectionId === id;
			tab.setAttribute("aria-selected", String(selected));
			tab.tabIndex = selected ? 0 : -1;
			panel.hidden = !selected;
			if (selected && focus) tab.focus();
		}
	}

	/** Moves the selection with Left, Right, Home or End, and wraps at each end. */
	private moveSection(from: SectionId, event: KeyboardEvent): void {
		const index = SECTIONS.findIndex((section) => section.id === from);
		const last = SECTIONS.length - 1;
		let next: number;
		if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
		else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = last;
		else return;
		event.preventDefault();
		const target = SECTIONS[next];
		if (target) this.selectSection(target.id, true);
	}

	/**
	 * Renders the device name read-only, with an "Edit name" action that enables the field.
	 * A blur while the field is read-only does nothing. A blur after Edit name saves a sanitized name.
	 * After the save, or after a failure, the field shows the saved name and is read-only again.
	 */
	private renderDeviceNameControl(containerEl: HTMLElement): void {
		const { t } = this.text;
		let editing = false;
		let field: TextComponent | null = null;
		new Setting(containerEl)
			.setName(t("deviceNameName"))
			.setDesc(t("deviceNameDesc"))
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
				button.setButtonText(t("editName")).onClick(() => {
					if (!field) return;
					editing = true;
					field.setDisabled(false);
					field.inputEl.focus();
				}),
			);
	}

	/**
	 * Renders the master opt-in and category switches with persisted failure rollback. A saved
	 * master change enables or disables the category switches in place. The tab does not render
	 * again, so the keyboard focus stays where the owner has it.
	 */
	private renderSettingsSyncControls(containerEl: HTMLElement): void {
		const { t } = this.text;
		this.categoryToggles = [];
		new Setting(containerEl)
			.setName(t("masterName"))
			.setDesc(t("masterDesc"))
			.addToggle((toggle) => {
				toggle.setValue(this.settings.settingsSync.enabled);
				toggle.onChange(async (enabled) => {
					const next = { ...this.settings.settingsSync, enabled };
					try {
						await this.onSettingsSyncPolicyChange(next);
						Object.assign(this.settings.settingsSync, next);
						for (const category of this.categoryToggles)
							category.setDisabled(!enabled);
					} catch {
						toggle.setValue(this.settings.settingsSync.enabled);
					}
				});
			});
		this.renderSettingsCategory(
			containerEl,
			t("categoryAppearance"),
			"appearance",
		);
		this.renderSettingsCategory(containerEl, t("categoryCore"), "core");
		this.renderSettingsCategory(
			containerEl,
			t("categoryCommunityPlugins"),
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
			.setDesc(this.text.t("categoryDesc"))
			.addToggle((toggle) => {
				toggle.setValue(this.settings.settingsSync[category]);
				toggle.setDisabled(!this.settings.settingsSync.enabled);
				this.categoryToggles.push(toggle);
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

	/**
	 * Renders the session status line, the connection message and the place of the authorization
	 * link. The message is a polite live region, because it changes after a Connect action.
	 */
	private renderConnectionState(containerEl: HTMLElement): void {
		const state = createElement("div", "vw-connection-state");
		this.statusElement = createElement(
			"p",
			"vw-muted",
			this.sessionStatusText(),
		);
		this.connectionMessage = createElement("p", "vw-status-message");
		this.connectionMessage.setAttribute("role", "status");
		this.connectionMessage.setAttribute("aria-live", "polite");
		this.authorizationSlot = createElement("div", "");
		state.append(
			this.statusElement,
			this.connectionMessage,
			this.authorizationSlot,
		);
		containerEl.append(state);
	}

	/**
	 * Renders the theme control of this device: "Match Obsidian", then each registered theme.
	 * A selection applies at once. When the save fails, the saved theme and its option come back.
	 */
	private renderThemeControl(containerEl: HTMLElement): void {
		const { t } = this.text;
		new Setting(containerEl)
			.setName(t("themeName"))
			.setDesc(t("themeDesc"))
			.addDropdown((dropdown) => {
				dropdown.addOption(MATCH_OBSIDIAN, t("themeMatch"));
				for (const theme of THEMES) dropdown.addOption(theme.id, theme.label);
				dropdown.setValue(this.theme ?? MATCH_OBSIDIAN);
				dropdown.onChange(async (value) => {
					const previous = this.theme;
					const next = value === MATCH_OBSIDIAN ? null : value;
					this.applyTheme(next);
					try {
						await saveThemePreference(this.app, this.theme);
					} catch {
						this.applyTheme(previous);
						dropdown.setValue(previous ?? MATCH_OBSIDIAN);
					}
				});
			});
	}

	/**
	 * Applies one theme to the scope root. Only a registered theme id reaches the attribute.
	 * Null, or any other value, removes the attribute, which is "Match Obsidian".
	 */
	private applyTheme(theme: string | null): void {
		this.theme = theme !== null && isThemeId(theme) ? theme : null;
		if (this.theme) this.rootElement?.setAttribute(THEME_ATTRIBUTE, this.theme);
		else this.rootElement?.removeAttribute(THEME_ATTRIBUTE);
	}

	/**
	 * Starts authorization from settings or status controls with one stale-result fence and safe errors.
	 * It shows the Connection section, because the link and the message are there. Only the newest
	 * action of the current view shows a link or an error. Each action enables its own button
	 * again when its request ends, also when a newer action started in the meantime.
	 */
	async startConnection(button?: {
		/** Disables the initiating control until this action settles. */
		setDisabled(disabled: boolean): void;
	}): Promise<void> {
		const viewGeneration = this.settingsGeneration;
		const actionGeneration = ++this.connectionActionGeneration;
		const session = this.getSession();
		this.authorizationElement?.remove();
		this.authorizationElement = null;
		this.setConnectionMessage("", false);
		this.hasPendingInstructions = false;
		if (this.sections.size > 0) this.selectSection("connection");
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
				this.setConnectionMessage(this.text.t("authorizationFailed"), true);
			}
		} finally {
			// The button belongs to this request, not to the newest action. A newer action that
			// started from another control never enables it, so this request must.
			button?.setDisabled(false);
		}
	}

	/** Stops the clock of the relative times, then lets Obsidian remove the tab content. */
	hide(): void {
		this.stopClock();
		super.hide();
	}

	/**
	 * Starts the one timer that keeps the relative times of the sync panel current while the tab
	 * is open. It does nothing for a tab without a sync panel. The timer is registered with the
	 * plugin, so Obsidian clears it when the plugin unloads. A tick does no work while the
	 * document is hidden. When the document shows again, the times update at once. A tab that
	 * left the page without {@link hide} stops the timer at its next tick.
	 */
	private startClock(): void {
		this.stopClock();
		if (!this.syncProjection || !this.syncActions) return;
		const timer = window.setInterval(() => {
			if (this.containerEl.isConnected === false) this.stopClock();
			else if (!document.hidden) this.statusPanel?.refreshTimes();
		}, CLOCK_INTERVAL_MS);
		this.owner.registerInterval(timer);
		/** Updates the times when the document shows again. */
		const onVisibility = () => {
			if (!document.hidden) this.statusPanel?.refreshTimes();
		};
		document.addEventListener("visibilitychange", onVisibility);
		this.clock = { timer, onVisibility };
	}

	/**
	 * Stops the timer and removes the visibility listener of {@link startClock}. It does nothing
	 * when no clock runs. The plugin calls it at unload, because Obsidian clears a registered
	 * timer but not this listener.
	 */
	stopClock(): void {
		if (!this.clock) return;
		window.clearInterval(this.clock.timer);
		document.removeEventListener("visibilitychange", this.clock.onVisibility);
		this.clock = null;
	}

	/** Updates the visible status with a fixed enum value and no OAuth response data. */
	refreshStatus(): void {
		if (this.statusElement)
			this.statusElement.textContent = this.sessionStatusText();
		if (!this.getSession().getAuthorizationUrl()) {
			this.authorizationElement?.remove();
			this.authorizationElement = null;
			if (this.hasPendingInstructions) {
				this.setConnectionMessage("", false);
				this.hasPendingInstructions = false;
			}
		}
		this.renderSyncStatus();
	}

	/** Text of the session status line, such as "Status: connected". */
	private sessionStatusText(): string {
		const { t } = this.text;
		return t("sessionStatus", {
			status: t(SESSION_STATUS_TEXT[this.getStatus()]),
		});
	}

	/** Sets the connection message as plain text. `isError` selects the error color. */
	private setConnectionMessage(message: string, isError: boolean): void {
		if (!this.connectionMessage) return;
		this.connectionMessage.textContent = message;
		this.connectionMessage.classList.toggle("is-error", isError);
		this.connectionMessage.classList.toggle("is-pending", !isError);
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
		this.setConnectionMessage(
			this.text.t(
				Platform.isMobile ? "authorizationMobile" : "authorizationDesktop",
			),
			false,
		);
		this.hasPendingInstructions = true;
	}

	/**
	 * Adds a native link whose click opens the live authorization URL directly. The link opens
	 * in the system browser without an opener. A click on a link whose URL is no longer the
	 * pending one does nothing and removes the link.
	 */
	private renderAuthorizationControl(url: string): void {
		this.authorizationElement?.remove();
		this.authorizationElement = null;
		if (!this.authorizationSlot) return;
		const link = createElement(
			"a",
			"vw-link",
			this.text.t("openAuthorizationPage"),
		);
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
		this.authorizationSlot.append(link);
		this.authorizationElement = link;
	}

	/**
	 * Refreshes the hero and the detail panel from the safe sync projection, without exposing
	 * transport or credential data. See {@link announceState} for the live region.
	 */
	private renderSyncStatus(): void {
		if (
			!this.syncElement ||
			!this.heroElement ||
			!this.syncProjection ||
			!this.syncActions
		)
			return;
		const projection = this.syncProjection();
		if (!projection) return;
		if (!this.statusPanel || this.statusPanel.locale !== this.text.locale)
			this.statusPanel = new SyncStatusPanel(
				this.observeOwnerActions(this.syncActions),
				this.text,
			);
		this.heroElement.hidden = false;
		this.statusPanel.renderHero(
			this.heroElement,
			projection,
			this.settings.deviceName,
		);
		this.statusPanel.render(this.syncElement, projection);
		this.announceState(projection, this.statusPanel.describeState(projection));
	}

	/**
	 * Returns the actions with the four sync actions of the hero wrapped, so the tab knows when
	 * the owner asked for sync work. The wrapped action still runs unchanged.
	 */
	private observeOwnerActions(actions: SyncStatusActions): SyncStatusActions {
		/** Records the time of the owner action, then runs it. */
		const observed = (action: () => void) => () => {
			this.ownerActionAt = Date.now();
			action();
		};
		return {
			...actions,
			syncNow: observed(() => actions.syncNow()),
			pause: observed(() => actions.pause()),
			resume: observed(() => actions.resume()),
			reconnect: observed(() => actions.reconnect()),
		};
	}

	/**
	 * Writes the state name into the live region when the state changed. A background poll goes
	 * from a state to `syncing` and back many times each hour. The region does not announce this
	 * `syncing` state, so the return to the state before it is not a change and is silent too.
	 * After a sync action of the owner, `syncing` and the state after it are announced.
	 */
	private announceState(projection: SyncStatusProjection, name: string): void {
		if (!this.liveElement || projection.state === this.announcedState) return;
		const ownerAsked =
			this.ownerActionAt !== null &&
			Date.now() - this.ownerActionAt < OWNER_ACTION_WINDOW_MS;
		if (
			projection.state === "syncing" &&
			this.announcedState !== null &&
			!ownerAsked
		)
			return;
		this.liveElement.textContent = this.text.t("syncStatusAnnouncement", {
			state: name,
		});
		this.announcedState = projection.state;
		if (projection.state !== "syncing") this.ownerActionAt = null;
	}
}
