/**
 * Preferences of the owner. The service stores the shared ones (theme, language and time zone),
 * and each device of the owner reads the same value. The view options of one device stay in the
 * local storage of its browser.
 *
 * The service is the source of the shared values. The browser keeps the last known value only
 * to start without a change of the look: a local storage entry for the application, and the two
 * cookies that the Worker reads for the document.
 * @packageDocumentation
 */
import {
	type ApiFailure,
	type ApiResult,
	type ConsoleApi,
	parseAnswer,
} from "@console/api";
import { deviceTimeZone, setFormatPreferences } from "@console/format";
import { nextSequence, Poller } from "@console/poller";
import {
	DEFAULT_OWNER_PREFERENCES,
	type OwnerPreferences,
	OwnerPreferencesSchema,
} from "@vaultwire/protocol";
import {
	DEFAULT_LOCALE_ID,
	isLocaleId,
	isThemeId,
	LOCALE_COOKIE,
	type LocaleId,
	negotiateLocale,
	THEME_COOKIE,
} from "@vaultwire/ui";

/** The three views of the device indicators. */
export const SYNC_VIEWS = ["bars", "compact", "large"] as const;

/** One view of the device indicators. */
export type SyncView = (typeof SYNC_VIEWS)[number];

/** View of the reference look. */
export const DEFAULT_SYNC_VIEW: SyncView = "compact";

/** Local storage key of the device view. */
export const SYNC_VIEW_KEY = "vw-sync-view";

/** Local storage key of the last shared preferences that the service gave, as JSON. */
export const PREFERENCES_CACHE_KEY = "vw-owner-preferences";

/**
 * Local storage key that says that this browser is done with the first save: the service has
 * the theme and the language that this browser held, or the browser held none.
 */
export const PREFERENCES_MIGRATED_KEY = "vw-preferences-migrated";

/** Path of the preferences in the owner API. */
const PREFERENCES_PATH = "/preferences";

/** Lifetime of a preference cookie in seconds: one year. */
const COOKIE_SECONDS = 31_536_000;

/** What the console shows now: the applied theme, the language of the texts and the view. */
export interface Preferences {
	/** Id of the selected theme. `null` follows the color scheme of the system. */
	readonly theme: string | null;
	/** Interface language. */
	readonly locale: LocaleId;
	/** View of the device indicators. */
	readonly view: SyncView;
}

/** Name of one shared preference. */
export type SharedField = "theme" | "language" | "time_zone";

/** The save state of one control of the Profile. */
export type FieldNote =
	/** The change runs. */
	| { readonly kind: "saving" }
	/** The service, or the browser for a device option, has the value. */
	| { readonly kind: "saved" }
	/** Another device saved first. The control shows the value of the service. */
	| { readonly kind: "elsewhere" }
	/** The change has no known result, and the read of the stored value did not end. */
	| { readonly kind: "checking" }
	/**
	 * The service refused the change for another revision and did not give the current value.
	 * The read of that value did not end.
	 */
	| { readonly kind: "stale" }
	/** The change had no known result. The control shows the stored value, which is another one. */
	| { readonly kind: "unconfirmed" }
	/** The change did not run. */
	| { readonly kind: "failed"; readonly failure: ApiFailure };

/** What the application knows about the preferences. */
export interface ProfileState {
	/**
	 * The shared preferences that show now. Before `loaded`, they are the last known value of
	 * this browser. While a change runs, they hold the new value.
	 */
	readonly shared: OwnerPreferences;
	/** True after a read of the service gave the preferences. Before it, no change is sent. */
	readonly loaded: boolean;
	/** Why the last read of the preferences gave no data. `null` after a read that gave data. */
	readonly failure: ApiFailure | null;
	/**
	 * True while no change of a shared preference can start: before the first data, and after a
	 * change whose result or current value is not known, until a later read gives data. A choice
	 * that the owner makes while another change runs is not refused: it waits for that answer.
	 */
	readonly busy: boolean;
	/** IANA name of the time zone of this device at the last check. */
	readonly deviceZone: string;
	/** Language of the texts: the selected one, or the language of the browser for `auto`. */
	readonly locale: LocaleId;
	/** View of the device indicators, of this browser. */
	readonly view: SyncView;
	/** Save state of each control. A control without a state has no entry. */
	readonly notes: Readonly<Partial<Record<SharedField | "view", FieldNote>>>;
}

/** Parts that a preferences store needs. */
export interface PreferenceStoreOptions {
	/** Client of the owner API. */
	readonly api: ConsoleApi;
	/** Document that shows the theme and the language, and holds the two cookies. */
	readonly document: Document;
	/** Local storage, or `null` in a browser that blocks it. */
	readonly storage: Storage | null;
	/** Milliseconds between two reads of the service. Zero or less reads one time. */
	readonly interval: number;
	/** Give the languages of the browser, best first. The default reads `navigator`. */
	readonly languages?: () => readonly string[];
}

/** Tell if a value is a device view. */
function isSyncView(value: unknown): value is SyncView {
	return SYNC_VIEWS.some((view) => view === value);
}

/** Read from storage. A browser that blocks storage gives `null`. */
function readStored(storage: Storage | null, key: string): string | null {
	try {
		return storage?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

/** Write to storage. A browser that blocks storage keeps the value for this visit only. */
function writeStored(storage: Storage | null, key: string, value: string) {
	try {
		storage?.setItem(key, value);
	} catch {
		// The value stays in memory for this visit.
	}
}

/** Read the value of one cookie of the document. `null` when the cookie is absent. */
function readCookie(document: Document, name: string): string | null {
	const pair = document.cookie
		.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${name}=`));
	return pair === undefined ? null : pair.slice(name.length + 1);
}

/** Write or remove one preference cookie for every page of the service. */
function writeCookie(
	document: Document,
	name: string,
	value: string | null,
): void {
	const life =
		value === null
			? "Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
			: `Max-Age=${COOKIE_SECONDS}`;
	document.cookie = `${name}=${value ?? ""}; Path=/; ${life}; SameSite=Lax; Secure`;
}

/** Tell if two values of the shared preferences are equal, revision included. */
function sameShared(one: OwnerPreferences, other: OwnerPreferences): boolean {
	return (
		one.revision === other.revision &&
		one.theme === other.theme &&
		one.language === other.language &&
		one.time_zone === other.time_zone
	);
}

/** The shared values without their revision. */
type SharedValues = Omit<OwnerPreferences, "revision">;

/** A change whose effect the store does not know, until a later read gives the stored value. */
interface Doubt {
	/** Control that shows the state of the change. */
	readonly field: SharedField;
	/** The values that the change asked for. */
	readonly wanted: OwnerPreferences;
	/**
	 * True when the service refused the change for another revision without the current value.
	 * The change then did not run. False for a change with an unknown result.
	 */
	readonly refused: boolean;
	/** True for the first save, whose result no control shows. */
	readonly silent?: boolean;
}

/**
 * Holds the preferences of the owner for the application. It reads the shared ones from the
 * service at the start, at each interval and on request, applies them to the document and to
 * the formats, and saves one change at a time at the revision that it read.
 *
 * It never sends a change again by itself. A choice that the owner makes while a change runs is
 * a new change: the store keeps the latest one for each field and sends it one time after the
 * answer, at the revision of that answer. After a change whose effect is not known, no change
 * can start until a read that started after that change gave data. A read that started before
 * a change ended never shows, because it can hold the value from before the change.
 *
 * Only a value that the service gave enters the cookies and the local storage entry. A choice
 * that waits for its answer is only in memory and on the screen, so a reload never sends it.
 */
export class PreferenceStore {
	/** Current state. Each change of it makes a new object. */
	state: ProfileState;
	private readonly options: PreferenceStoreOptions;
	private readonly poller: Poller<OwnerPreferences>;
	private readonly listeners = new Set<() => void>();
	/**
	 * Theme and language cookies that this browser held when the store was made, from before
	 * the service stored preferences. `null` when the first save is done, and when the browser
	 * held none.
	 */
	private legacy: Pick<OwnerPreferences, "theme" | "language"> | null;
	/** True after this page sent, or tried to send, the first save. It tries one time. */
	private migrationTried = false;
	/** True while a change runs. */
	private saving = false;
	/**
	 * The revision that each saved change of this console made, by the revision that the change
	 * named. It tells a save of this console from a change of another device.
	 */
	private readonly own = new Map<number, number>();
	/** The latest choice of each field that the owner made while a change ran. */
	private queued: Partial<SharedValues> = {};
	/**
	 * The last value that the service gave. `null` before the first one. The next change names
	 * its revision.
	 */
	private stored: OwnerPreferences | null = null;
	/**
	 * Order number of the end of the last change. A read shows only when it started after this
	 * number.
	 */
	private barrier = 0;
	/** Order number of the read whose data shows now. */
	private shownSequence = 0;
	/** The change whose effect is not known. `null` without one. */
	private doubt: Doubt | null = null;
	private running = false;

	/**
	 * Read the last known preferences of this browser, show them on the document and set the
	 * formats to them. The application makes the store before its first render, so the first
	 * paint has the cached theme and language. Nothing loads before `start`.
	 */
	constructor(options: PreferenceStoreOptions) {
		this.options = options;
		const { document, storage } = options;
		const root = document.documentElement;
		const theme = readCookie(document, THEME_COOKIE);
		const locale = readCookie(document, LOCALE_COOKIE);
		this.legacy =
			readStored(storage, PREFERENCES_MIGRATED_KEY) === null &&
			(isThemeId(theme) || isLocaleId(locale))
				? {
						theme: isThemeId(theme)
							? (theme as OwnerPreferences["theme"])
							: null,
						language: isLocaleId(locale)
							? (locale as OwnerPreferences["language"])
							: "auto",
					}
				: null;
		const cached = this.readCache();
		const shown = root.getAttribute("data-vw-theme");
		// Without a cache, the document is the last known value: the Worker set its theme and its
		// language from the cookies and from the language of the browser.
		const shared: OwnerPreferences = cached ?? {
			...DEFAULT_OWNER_PREFERENCES,
			theme: isThemeId(shown) ? (shown as OwnerPreferences["theme"]) : null,
			// The cookie counts only when the document shows its language.
			language:
				isLocaleId(locale) && locale === root.lang
					? (locale as OwnerPreferences["language"])
					: "auto",
		};
		const stored = readStored(storage, SYNC_VIEW_KEY);
		this.state = {
			shared,
			loaded: false,
			failure: null,
			busy: true,
			deviceZone: deviceTimeZone(),
			locale:
				shared.language !== "auto"
					? shared.language
					: isLocaleId(root.lang)
						? (root.lang as LocaleId)
						: DEFAULT_LOCALE_ID,
			view: isSyncView(stored) ? stored : DEFAULT_SYNC_VIEW,
			notes: {},
		};
		// Without a cache entry the document already shows the last known value.
		if (cached) this.applyLook(shared, this.state.locale);
		else
			setFormatPreferences({
				timeZone: shared.time_zone,
				locale: this.state.locale,
			});
		this.poller = new Poller<OwnerPreferences>({
			load: (signal) =>
				this.options.api.read(PREFERENCES_PATH, OwnerPreferencesSchema, signal),
			interval: options.interval,
			isVisible: () => document.visibilityState !== "hidden",
			onChange: () => this.onRead(),
		});
	}

	/** Read the service and keep reading. */
	start(): void {
		this.running = true;
		this.poller.start();
	}

	/** Stop the reads. An answer that arrives later shows nothing. */
	stop(): void {
		this.running = false;
		this.poller.stop();
	}

	/** Tell `listener` each time the state changes. It gives the function that removes it. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/**
	 * Read the service now, for a window that got the focus or a retry of the owner. It sends no
	 * change. It also checks the time zone of the device, which can change while the page is
	 * open. The promise gives `true` when a read that started after this call gave data.
	 */
	refresh(): Promise<boolean> {
		const deviceZone = deviceTimeZone();
		if (deviceZone !== this.state.deviceZone) this.publish({ deviceZone });
		return this.poller.refresh();
	}

	/** Tell the store that the tab changed between visible and hidden. */
	visibilityChanged(): void {
		this.poller.visibilityChanged();
	}

	/**
	 * Save one shared preference at the revision that the service gave last. The new value shows
	 * at once. The call does nothing while `busy` is true and for the value that already shows.
	 * While another change runs, the store keeps this choice and sends it after that answer, when
	 * the answer is a saved change. The store sends each change one time:
	 * - A saved change shows the answer of the service.
	 * - The `412 stale_revision` refusal shows the current value that the refusal carries. Without
	 *   that value, each change is blocked until a later read gives it.
	 * - A failure that proves that nothing changed shows the stored value again.
	 * - An unknown result blocks each change until a later read gives the stored value.
	 *
	 * `observed` is the revision that the owner read when a control with a list opened. The
	 * saves of this console after that read move it forward. When another device changed the
	 * preferences after that read, the change goes out at the observed revision, so the service
	 * refuses it and the owner sees the current value. The store never sends such a choice at a
	 * revision that the owner did not read. Without `observed`, the change names the last
	 * revision of the service.
	 */
	async change<Field extends SharedField>(
		field: Field,
		value: OwnerPreferences[Field],
		observed?: number,
	): Promise<void> {
		const { shared } = this.state;
		const stored = this.stored;
		if (this.state.busy || !stored || shared[field] === value) return;
		if (this.saving) {
			this.queued = { ...this.queued, [field]: value };
			this.show({ ...shared, [field]: value }, { [field]: { kind: "saving" } });
			return;
		}
		let revision = observed ?? stored.revision;
		// A save of this console is not a change of another device.
		for (
			let next = this.own.get(revision);
			next !== undefined;
			next = this.own.get(revision)
		)
			revision = next;
		await this.send(field, { ...stored, [field]: value, revision });
	}

	/** Keep the view of the device indicators in this browser. It sends nothing. */
	setView(view: SyncView): void {
		writeStored(this.options.storage, SYNC_VIEW_KEY, view);
		this.publish({
			view,
			notes: { ...this.state.notes, view: { kind: "saved" } },
		});
	}

	/**
	 * Send one change and show its result. `wanted` holds the revision that the service gave
	 * last. After a saved change, the choices that the owner made meanwhile go out as one more
	 * change. Each other result drops those choices: the owner then sees the stored value and
	 * decides again.
	 */
	private async send(
		field: SharedField,
		wanted: OwnerPreferences,
	): Promise<ApiResult<OwnerPreferences>> {
		this.saving = true;
		this.show(wanted, { [field]: { kind: "saving" } });
		const result = await this.options.api.change(
			PREFERENCES_PATH,
			wanted,
			OwnerPreferencesSchema,
		);
		this.saving = false;
		const queued = this.queued;
		this.queued = {};
		// A read that is open now can hold the value from before this change.
		this.barrier = nextSequence();
		if (!this.running) return result;
		if (result.ok) {
			if (result.data.revision > wanted.revision)
				this.own.set(wanted.revision, result.data.revision);
			const next = { ...result.data, ...queued };
			const more = (Object.keys(queued) as SharedField[]).find(
				(name) => next[name] !== result.data[name],
			);
			this.accept(result.data, { [field]: { kind: "saved" } });
			if (more) await this.send(more, next);
			return result;
		}
		const { failure } = result;
		const stale =
			failure.kind === "refused" && failure.code === "stale_revision";
		if (stale && failure.preferences) {
			this.accept(failure.preferences, { [field]: { kind: "elsewhere" } });
			return result;
		}
		if (failure.kind === "unknown" || stale) {
			// The stored value is not known. The owner sees the choice until the read gives it.
			this.doubt = { field, wanted, refused: stale };
			this.show(wanted, { [field]: { kind: stale ? "stale" : "checking" } });
			void this.poller.refresh();
			return result;
		}
		this.show(this.fallback(), { [field]: { kind: "failed", failure } });
		return result;
	}

	/**
	 * Give the value to show when a change provably did not run: the last value of the service,
	 * with the old theme and language of this browser while the first save is not done.
	 */
	private fallback(): OwnerPreferences {
		const stored = this.stored ?? this.state.shared;
		return stored.revision === 0 && this.legacy
			? { ...stored, ...this.legacy }
			: stored;
	}

	/** Handle a new state of the reads. */
	private onRead(): void {
		if (!this.running) return;
		const { data, failure } = this.poller.state;
		const sequence = this.poller.dataSequence ?? 0;
		const fresh =
			data !== null &&
			failure === null &&
			!this.saving &&
			sequence > this.barrier &&
			sequence !== this.shownSequence;
		if (!fresh) {
			if (failure !== this.state.failure) this.publish({ failure });
			return;
		}
		this.shownSequence = sequence;
		const doubt = this.doubt;
		this.doubt = null;
		// The service has no saved value, and this browser has old ones: they show, and the first
		// save sends them.
		const first = data.revision === 0 && this.legacy !== null;
		if (doubt) {
			// The read started after the change ended, so it says what that change did.
			const ran =
				!doubt.refused && doubt.wanted[doubt.field] === data[doubt.field];
			this.accept(
				data,
				doubt.silent
					? {}
					: {
							[doubt.field]: {
								kind: ran
									? "saved"
									: doubt.refused
										? "elsewhere"
										: "unconfirmed",
							},
						},
			);
			return;
		}
		this.accept(data);
		if (first && !this.migrationTried) void this.migrate(this.fallback());
	}

	/**
	 * First save: the service has no saved preferences, and this browser held a theme or a
	 * language from before the service stored them. Send those values one time for this page.
	 * The old values stay in the browser until the service saved them (a `200` answer) or a value
	 * of the service has a revision above 0. After each other result they stay on the screen and
	 * in the cookies, and a later visit sends them.
	 */
	private async migrate(wanted: OwnerPreferences): Promise<void> {
		this.migrationTried = true;
		await this.send("theme", wanted);
		// The first save is not a choice that the owner made now, so no control shows its result.
		// A result that is not known keeps its state: the controls stay blocked until a read.
		if (this.doubt) this.doubt = { ...this.doubt, silent: true };
		else if (this.running)
			this.publish({ notes: { ...this.state.notes, theme: undefined } });
	}

	/**
	 * Show a value that the service gave, and keep it as the last known value of this browser:
	 * the local storage entry and the two cookies, which make the next document of the Worker
	 * start with it. A value with a revision above 0 ends the first save: the store then never
	 * reads the old cookie values again. `notes` replaces the save state of its controls.
	 */
	private accept(
		shared: OwnerPreferences,
		notes: ProfileState["notes"] = {},
	): void {
		this.stored = shared;
		const { document, storage } = this.options;
		if (shared.revision > 0) {
			this.legacy = null;
			writeStored(storage, PREFERENCES_MIGRATED_KEY, "1");
		}
		// While the first save is not done, the cookies keep the old values of this browser.
		if (!this.legacy) {
			writeStored(storage, PREFERENCES_CACHE_KEY, JSON.stringify(shared));
			writeCookie(document, THEME_COOKIE, shared.theme);
			writeCookie(
				document,
				LOCALE_COOKIE,
				shared.language === "auto" ? null : shared.language,
			);
		}
		// The old values of this browser show while the first save is not done.
		const shown = this.fallback();
		const same =
			this.state.loaded &&
			this.state.failure === null &&
			!this.state.busy &&
			sameShared(shown, this.state.shared) &&
			Object.keys(notes).length === 0;
		// A read that changed nothing must not render the application again.
		if (same) return;
		this.show(shown, notes, true);
	}

	/**
	 * Show shared preferences on the screen. `loaded` marks them as a value of the service, which
	 * also ends a read failure. The value does not enter the cookies or the local storage.
	 */
	private show(
		shared: OwnerPreferences,
		notes: ProfileState["notes"],
		loaded = this.state.loaded,
	): void {
		const locale =
			shared.language === "auto" ? this.browserLocale() : shared.language;
		this.applyLook(shared, locale);
		this.publish({
			shared,
			locale,
			loaded,
			...(loaded ? { failure: null } : {}),
			// Only the controls of the change that runs, or of the last result, have a save state,
			// so an old "Saved" never stays beside a value that changed after it.
			notes: {
				...(this.state.notes.view ? { view: this.state.notes.view } : {}),
				...(this.saving
					? Object.fromEntries(
							Object.entries(this.state.notes).filter(
								([, note]) => note?.kind === "saving",
							),
						)
					: {}),
				...notes,
			},
		});
	}

	/** Give the language of the browser that the console has, else the default language. */
	private browserLocale(): LocaleId {
		const languages =
			this.options.languages?.() ??
			(typeof navigator === "object" ? (navigator.languages ?? []) : []);
		return negotiateLocale(
			languages
				.map((language, index) => `${language};q=${1 - index / 1_000}`)
				.join(","),
		);
	}

	/** Show preferences on the document and set the formats to them. It stores nothing. */
	private applyLook(shared: OwnerPreferences, locale: LocaleId): void {
		const root = this.options.document.documentElement;
		if (shared.theme === null) root.removeAttribute("data-vw-theme");
		else root.setAttribute("data-vw-theme", shared.theme);
		root.lang = locale;
		setFormatPreferences({ timeZone: shared.time_zone, locale });
	}

	/** Read the last known shared preferences of this browser. `null` without a valid entry. */
	private readCache(): OwnerPreferences | null {
		const text = readStored(this.options.storage, PREFERENCES_CACHE_KEY);
		if (text === null) return null;
		try {
			return (
				parseAnswer(OwnerPreferencesSchema, JSON.parse(text))?.data ?? null
			);
		} catch {
			return null;
		}
	}

	/** Keep a new state and tell the listeners. */
	private publish(part: Partial<ProfileState>): void {
		const next = { ...this.state, ...part };
		this.state = { ...next, busy: !next.loaded || this.doubt !== null };
		for (const listener of this.listeners) listener();
	}
}
