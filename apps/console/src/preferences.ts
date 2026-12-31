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
import { setFormatPreferences } from "@console/format";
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
	 * True while no change of a shared preference can start: before the first data, while a
	 * change runs, and after a change with an unknown result until a later read gives data.
	 */
	readonly busy: boolean;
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

/**
 * Holds the preferences of the owner for the application. It reads the shared ones from the
 * service at the start, at each interval and on request, applies them to the document and to
 * the formats, and saves one change at a time at the revision that it read.
 *
 * It never sends a change again by itself. After a change with an unknown result, no change can
 * start until a read that started after that change gave data. A read that started before a
 * change ended never shows, because it can hold the value from before the change.
 */
export class PreferenceStore {
	/** Current state. Each change of it makes a new object. */
	state: ProfileState;
	private readonly options: PreferenceStoreOptions;
	private readonly poller: Poller<OwnerPreferences>;
	private readonly listeners = new Set<() => void>();
	/**
	 * Theme and language cookies that this browser held when the store was made, before the
	 * first save. `null` after the first save is done, and when the browser held none.
	 */
	private legacy: Pick<OwnerPreferences, "theme" | "language"> | null;
	/** True after this page sent, or tried to send, the first save. It tries one time. */
	private migrationTried = false;
	/** Shared field of the change that runs now. `null` when none runs. */
	private saving: SharedField | null = null;
	/**
	 * Order number of the end of the last change. A read shows only when it started after this
	 * number.
	 */
	private barrier = 0;
	/** Order number of the read whose data shows now. */
	private shownSequence = 0;
	/**
	 * The field and the wanted value of a change with an unknown result, until a read that
	 * started after it gives data. `null` without such a change.
	 */
	private doubt: { field: SharedField; wanted: OwnerPreferences } | null = null;
	/** True when the store started from a cache entry and not from the document. */
	private readonly cached: boolean;
	private running = false;

	/**
	 * Read the last known preferences of this browser and set the formats to them. Nothing loads,
	 * and the document does not change, before `start`.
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
		this.cached = cached !== null;
		const stored = readStored(storage, SYNC_VIEW_KEY);
		this.state = {
			shared,
			loaded: false,
			failure: null,
			busy: true,
			locale:
				shared.language !== "auto"
					? shared.language
					: isLocaleId(root.lang)
						? (root.lang as LocaleId)
						: DEFAULT_LOCALE_ID,
			view: isSyncView(stored) ? stored : DEFAULT_SYNC_VIEW,
			notes: {},
		};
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

	/**
	 * Apply the cached preferences to the document, then read the service and keep reading.
	 * Without a cache entry the document already shows the last known value, and it stays as it is.
	 */
	start(): void {
		this.running = true;
		if (this.cached) this.apply(this.state.shared, this.state.locale);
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
	 * change. The promise gives `true` when a read that started after this call gave data.
	 */
	refresh(): Promise<boolean> {
		return this.poller.refresh();
	}

	/** Tell the store that the tab changed between visible and hidden. */
	visibilityChanged(): void {
		this.poller.visibilityChanged();
	}

	/**
	 * Save one shared preference at the revision that the store read. The new value shows at
	 * once. The call does nothing while `busy` is true and for the value that is already stored.
	 * The store sends the change one time:
	 * - A saved change shows the answer of the service.
	 * - The `412 stale_revision` refusal shows the current value that the refusal carries.
	 * - A failure that proves that nothing changed shows the earlier value again.
	 * - An unknown result blocks each change until a later read gives the stored value.
	 */
	async change<Field extends SharedField>(
		field: Field,
		value: OwnerPreferences[Field],
	): Promise<void> {
		const before = this.state.shared;
		if (this.state.busy || before[field] === value) return;
		await this.send(field, { ...before, [field]: value }, before);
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
	 * Send one change and show its result. `wanted` holds the revision that the store read.
	 * `before` is the value to show again when the change provably did not run.
	 */
	private async send(
		field: SharedField,
		wanted: OwnerPreferences,
		before: OwnerPreferences,
	): Promise<ApiResult<OwnerPreferences>> {
		this.saving = field;
		this.show(wanted, { [field]: { kind: "saving" } });
		const result = await this.options.api.change(
			PREFERENCES_PATH,
			wanted,
			OwnerPreferencesSchema,
		);
		this.saving = null;
		// A read that is open now can hold the value from before this change.
		this.barrier = nextSequence();
		if (!this.running) return result;
		if (result.ok) {
			this.accept(result.data, { [field]: { kind: "saved" } });
			return result;
		}
		const { failure } = result;
		if (failure.kind === "unknown") {
			this.doubt = { field, wanted };
			this.show(wanted, { [field]: { kind: "checking" } });
			void this.poller.refresh();
			return result;
		}
		if (
			failure.kind === "refused" &&
			failure.code === "stale_revision" &&
			failure.preferences
		) {
			this.accept(failure.preferences, { [field]: { kind: "elsewhere" } });
			return result;
		}
		// A stale revision without the current value: the next read gives it.
		const stale =
			failure.kind === "refused" && failure.code === "stale_revision";
		this.show(before, {
			[field]: stale ? { kind: "elsewhere" } : { kind: "failed", failure },
		});
		if (stale) void this.poller.refresh();
		return result;
	}

	/** Handle a new state of the reads. */
	private onRead(): void {
		if (!this.running) return;
		const { data, failure } = this.poller.state;
		const sequence = this.poller.dataSequence ?? 0;
		const fresh =
			data !== null &&
			this.saving === null &&
			sequence > this.barrier &&
			sequence !== this.shownSequence;
		if (!fresh) {
			if (failure !== this.state.failure && this.saving === null)
				this.publish({ failure });
			return;
		}
		this.shownSequence = sequence;
		const doubt = this.doubt;
		this.doubt = null;
		if (doubt) {
			// The read started after the change with the unknown result ended, so it says what
			// that change did.
			const ran = doubt.wanted[doubt.field] === data[doubt.field];
			this.accept(data, {
				[doubt.field]: { kind: ran ? "saved" : "unconfirmed" },
			});
			return;
		}
		if (data.revision === 0 && this.legacy) {
			void this.migrate(data);
			return;
		}
		this.accept(data);
	}

	/**
	 * First save: the service has no saved preferences, and this browser held a theme or a
	 * language from before the service stored them. Send those values one time for this page.
	 * The browser is done with the first save when the change reached the service, whatever the
	 * service answered. A change that was not sent keeps the browser values on the screen, and
	 * a later visit sends them.
	 */
	private async migrate(read: OwnerPreferences): Promise<void> {
		const legacy = this.legacy;
		if (!legacy) return;
		const wanted = { ...read, ...legacy };
		if (this.migrationTried) {
			this.accept(wanted);
			return;
		}
		this.migrationTried = true;
		const result = await this.send("theme", wanted, wanted);
		const sent =
			result.ok ||
			(result.failure.kind !== "offline" && result.failure.kind !== "not_sent");
		if (sent) this.finishMigration();
		// The browser values stay on the screen, and the owner can change them.
		else if (this.running) this.accept(wanted);
		// The first save is not a choice that the owner made now, so no control shows its state.
		// A result that is not known keeps its state: the controls stay blocked until a read.
		if (this.doubt === null && this.running)
			this.publish({ notes: { ...this.state.notes, theme: undefined } });
	}

	/** Mark the first save as done. The store then never reads the old cookie values again. */
	private finishMigration(): void {
		this.legacy = null;
		writeStored(this.options.storage, PREFERENCES_MIGRATED_KEY, "1");
	}

	/**
	 * Show preferences that the service gave: keep them as the last known value, apply them and
	 * open the controls. `notes` replaces the save state of its controls.
	 */
	private accept(
		shared: OwnerPreferences,
		notes: ProfileState["notes"] = {},
	): void {
		// A service with saved preferences, or a browser without old values, needs no first save.
		if (shared.revision > 0 || !this.legacy) this.finishMigration();
		writeStored(
			this.options.storage,
			PREFERENCES_CACHE_KEY,
			JSON.stringify(shared),
		);
		const first = !this.state.loaded;
		const same =
			!first &&
			this.state.failure === null &&
			!this.state.busy &&
			sameShared(shared, this.state.shared) &&
			Object.keys(notes).length === 0;
		// A read that changed nothing must not render the application again.
		if (same) return;
		this.show(shared, notes, true);
	}

	/**
	 * Show shared preferences and apply them. `loaded` marks them as a value of the service, which
	 * also ends a read failure.
	 */
	private show(
		shared: OwnerPreferences,
		notes: ProfileState["notes"],
		loaded = this.state.loaded,
	): void {
		const locale =
			shared.language === "auto" ? this.browserLocale() : shared.language;
		this.apply(shared, locale);
		this.publish({
			shared,
			locale,
			loaded,
			...(loaded ? { failure: null } : {}),
			// One shared control at a time has a save state, so an old "Saved" never stays beside
			// a value that changed after it.
			notes: {
				...(this.state.notes.view ? { view: this.state.notes.view } : {}),
				...notes,
			},
		});
	}

	/** Give the language of the browser that the console has, else the default language. */
	private browserLocale(): LocaleId {
		const languages =
			this.options.languages?.() ??
			(typeof navigator === "object" ? navigator.languages : []);
		return negotiateLocale(
			languages
				.map((language, index) => `${language};q=${1 - index / 1_000}`)
				.join(","),
		);
	}

	/**
	 * Apply preferences to the document, to its two cookies and to the formats. The cookies make
	 * the next document of the Worker start with these values.
	 */
	private apply(shared: OwnerPreferences, locale: LocaleId): void {
		const { document } = this.options;
		const root = document.documentElement;
		if (shared.theme === null) root.removeAttribute("data-vw-theme");
		else root.setAttribute("data-vw-theme", shared.theme);
		root.lang = locale;
		writeCookie(document, THEME_COOKIE, shared.theme);
		writeCookie(
			document,
			LOCALE_COOKIE,
			shared.language === "auto" ? null : shared.language,
		);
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
		this.state = {
			...next,
			busy: !next.loaded || this.saving !== null || this.doubt !== null,
		};
		for (const listener of this.listeners) listener();
	}
}
