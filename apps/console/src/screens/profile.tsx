/**
 * Profile screen: the preferences that the service stores for the account (theme, language and
 * time zone), the view options that stay in this browser, and what the console knows about the
 * account. Each choice applies and saves at once. The screen has no save button.
 * @packageDocumentation
 */
import type { ApiFailure } from "@console/api";
import { useConsole } from "@console/context";
import { deviceTimeZone, knowsTimeZone, zoneOffset } from "@console/format";
import { type Translator, useTranslator } from "@console/i18n";
import {
	type FieldNote,
	SYNC_VIEWS,
	type SyncView,
} from "@console/preferences";
import {
	Button,
	failureText,
	Heading,
	Icon,
	reload,
	Section,
	Segmented,
} from "@console/ui";
import {
	OWNER_LANGUAGES,
	type OwnerPreferences,
	OwnerTimeZoneSchema,
} from "@vaultwire/protocol";
import { type IconName, LOCALES, THEMES } from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";
import { useId, useMemo, useState } from "preact/hooks";

/** Icon of each device view in the view control. */
const VIEW_ICONS: Readonly<Record<SyncView, IconName>> = {
	bars: "bars",
	compact: "rings",
	large: "ring",
};

/** Value of the select option that means the time zone of the device. */
const DEVICE_OPTION = "";

/** Name of the time zone UTC, which has its own option above the regions. */
const UTC = "UTC";

/** One time zone of the select. */
interface ZoneOption {
	/** IANA name, which is also the value that the service stores. */
	readonly name: string;
	/** Text of the option: the name and the offset now, such as `America/Bogota (UTC-5)`. */
	readonly label: string;
	/** Text that a search compares: the name in lower case, with spaces for underscores. */
	readonly search: string;
}

/** The time zones of one region, such as America. */
interface ZoneGroup {
	/** First part of the IANA names of the group. It is a proper name and has no translation. */
	readonly region: string;
	readonly zones: readonly ZoneOption[];
}

/** Give the text that a search compares for a time zone name or for a search text. */
function searchText(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/[_\s]+/g, " ");
}

/** Make the option of one time zone name. `at` is the instant of the offset. */
function zoneOption(name: string, at: number): ZoneOption {
	const offset = zoneOffset(name, at);
	return {
		name,
		label: name === UTC || !offset ? name : `${name} (${offset})`,
		search: searchText(name),
	};
}

/**
 * List the time zones that this browser knows, by region and by name, with their offset at
 * `at`. A browser without the list gives no group: the select then has the device option, UTC
 * and the stored time zone. Names without a region, and the `Etc` names, are not in the groups.
 */
function zoneGroups(at: number): readonly ZoneGroup[] {
	let names: readonly string[] = [];
	try {
		names = Intl.supportedValuesOf("timeZone");
	} catch {
		// The list stays empty.
	}
	const groups = new Map<string, ZoneOption[]>();
	for (const name of names) {
		const region = name.split("/")[0] ?? "";
		if (!name.includes("/") || region === "Etc") continue;
		const zones = groups.get(region) ?? [];
		zones.push(zoneOption(name, at));
		groups.set(region, zones);
	}
	return [...groups.entries()]
		.sort(([one], [other]) => one.localeCompare(other))
		.map(([region, zones]) => ({ region, zones }));
}

/** Give the text of the save state of one control. `here` marks a value of this browser. */
function noteText(
	translator: Translator,
	note: FieldNote,
	here: boolean,
): string {
	switch (note.kind) {
		case "saved":
			return translator.t(
				here ? "profile.note.savedHere" : "profile.note.saved",
			);
		case "failed":
			return translator.t("profile.note.failed", {
				reason: failureText(translator, note.failure),
			});
		default:
			return translator.t(`profile.note.${note.kind}`);
	}
}

/**
 * One control of the Profile with its title and its save state. The state is a live region, so
 * assistive technology says "Saved" or the reason of a failure. A state that needs the attention
 * of the owner is an alert.
 */
function Setting(props: {
	title: string;
	/** One sentence below the title. */
	hint?: string;
	note: FieldNote | undefined;
	/** True for a value that stays in this browser. */
	here?: boolean;
	/**
	 * Why the read of the stored value failed, while this control waits for that read. The
	 * control then says so and offers `retry`. `null` while the read runs or is not needed.
	 */
	unread?: ApiFailure | null;
	/** Read the stored value again. */
	retry?(): void;
	children: ComponentChildren;
}): JSX.Element {
	const translator = useTranslator();
	const { note } = props;
	const waits = note?.kind === "checking" || note?.kind === "stale";
	const unread = waits ? (props.unread ?? null) : null;
	const urgent =
		unread !== null ||
		(note !== undefined &&
			["elsewhere", "unconfirmed", "failed"].includes(note.kind));
	// A new sign-in or a new console is the only way to recover these two failures.
	const final = unread?.kind === "session" || unread?.kind === "mismatch";
	return (
		<div class="vw-pref">
			<h3 class="vw-h3">{props.title}</h3>
			{props.hint ? <p class="vw-note">{props.hint}</p> : null}
			{props.children}
			<p
				class={`vw-pref-note${urgent ? " is-urgent" : ""}`}
				role={urgent ? "alert" : "status"}
			>
				{note?.kind === "saved" ? <Icon name="check" /> : null}
				{urgent ? <Icon name="alert" /> : null}
				{unread
					? translator.t("profile.note.unread", {
							reason: failureText(translator, unread),
						})
					: note
						? noteText(translator, note, props.here === true)
						: null}
			</p>
			{unread ? (
				<Button
					class="vw-btn vw-btn--outline"
					onClick={final ? reload : props.retry}
				>
					{translator.t(
						unread.kind === "session"
							? "state.session.reload"
							: unread.kind === "mismatch"
								? "state.mismatch.reload"
								: "profile.note.reread",
					)}
				</Button>
			) : null}
		</div>
	);
}

/**
 * The time zone control: a search field and a native select with the names by region. The first
 * option is the time zone of the device, which the service stores as no time zone. The selected
 * time zone stays in the list when the search does not find it.
 */
function TimeZoneField(props: {
	value: string | null;
	blocked: boolean;
	onChange(value: string | null): void;
}): JSX.Element {
	const translator = useTranslator();
	const id = useId();
	const [query, setQuery] = useState("");
	// The offsets are those of the moment that the screen opened.
	const groups = useMemo(() => zoneGroups(Date.now()), []);
	const needle = searchText(query);
	const found = groups
		.map((group) => ({
			region: group.region,
			zones: group.zones.filter((zone) => zone.search.includes(needle)),
		}))
		.filter((group) => group.zones.length > 0);
	const { value } = props;
	const listed =
		value === null ||
		value === UTC ||
		found.some((group) => group.zones.some((zone) => zone.name === value));
	return (
		<div class="vw-zone">
			<div class="vw-field">
				<label for={`${id}-search`}>
					{translator.t("profile.zone.search")}
				</label>
				<input
					id={`${id}-search`}
					class="vw-input"
					type="search"
					autocomplete="off"
					spellcheck={false}
					value={query}
					onInput={(event) => setQuery(event.currentTarget.value)}
				/>
			</div>
			<div class="vw-field">
				<label for={id}>{translator.t("profile.zone")}</label>
				<select
					id={id}
					class="vw-select"
					value={value ?? DEVICE_OPTION}
					aria-disabled={props.blocked ? "true" : undefined}
					onChange={(event) => {
						const next = event.currentTarget.value;
						// A blocked select returns to the stored value at the next render.
						if (props.blocked) {
							event.currentTarget.value = value ?? DEVICE_OPTION;
							return;
						}
						if (next === DEVICE_OPTION) props.onChange(null);
						else if (OwnerTimeZoneSchema.safeParse(next).success)
							props.onChange(next);
					}}
				>
					<option value={DEVICE_OPTION}>
						{translator.t("profile.zone.device", { zone: deviceTimeZone() })}
					</option>
					<option value={UTC}>{UTC}</option>
					{listed || value === null ? null : (
						<option value={value}>{zoneOption(value, Date.now()).label}</option>
					)}
					{found.map((group) => (
						<optgroup key={group.region} label={group.region}>
							{group.zones.map((zone) => (
								<option key={zone.name} value={zone.name}>
									{zone.label}
								</option>
							))}
						</optgroup>
					))}
				</select>
			</div>
			{/* The region is always in the page, so assistive technology says a new text. */}
			<p class="vw-note" role="status">
				{needle && found.length === 0
					? translator.t("profile.zone.none")
					: null}
			</p>
			{value !== null && !knowsTimeZone(value) ? (
				<p class="vw-note vw-zone-unknown">
					<Icon name="alert" />
					{translator.t("profile.zone.unknown")}
				</p>
			) : null}
		</div>
	);
}

/** The Profile screen. */
export function ProfileScreen(): JSX.Element {
	const { profile, changePreference, setView, retryPreferences } = useConsole();
	const translator = useTranslator();
	const { shared, notes, busy } = profile;
	const save = changePreference;
	/** What each shared control needs to show a failed read of the stored value. */
	const read = { unread: profile.failure, retry: retryPreferences };
	return (
		<>
			<Heading
				title={translator.t("nav.profile")}
				lead={translator.t("profile.lead")}
			/>
			<Section
				title={translator.t("profile.account")}
				note={translator.t("profile.account.note")}
			>
				{profile.failure && !profile.loaded ? (
					<div class="vw-notice vw-notice--danger" role="alert">
						<p>
							{translator.t("profile.account.unread")}{" "}
							{failureText(translator, profile.failure)}
						</p>
						<Button class="vw-btn vw-btn--outline" onClick={retryPreferences}>
							{translator.t("common.retry")}
						</Button>
					</div>
				) : null}
				<Setting
					title={translator.t("appearance.theme")}
					note={notes.theme}
					{...read}
				>
					{/* biome-ignore lint/a11y/useSemanticElements: a fieldset would add a second border and legend box to this grid of buttons. */}
					<div
						class="vw-palette"
						role="group"
						aria-label={translator.t("appearance.theme")}
					>
						{THEMES.map((theme) => (
							<Button
								key={theme.id}
								class="vw-btn"
								blocked={busy}
								aria-pressed={shared.theme === theme.id}
								onClick={() =>
									save("theme", theme.id as OwnerPreferences["theme"])
								}
							>
								<span class="vw-swatch" data-vw-theme={theme.id} />
								{theme.label}
							</Button>
						))}
						<Button
							class="vw-btn"
							blocked={busy}
							aria-pressed={shared.theme === null}
							onClick={() => save("theme", null)}
						>
							<Icon name="theme" />
							<span class="vw-wrap">
								{translator.t("appearance.theme.system")}{" "}
								<small class="vw-theme-name">
									{translator.t("appearance.theme.system.note")}
								</small>
							</span>
						</Button>
					</div>
				</Setting>
				<Setting
					title={translator.t("appearance.language")}
					note={notes.language}
					{...read}
				>
					<Segmented
						label={translator.t("appearance.language")}
						value={shared.language}
						blocked={busy}
						onChange={(language) => save("language", language)}
						choices={OWNER_LANGUAGES.map((language) => ({
							value: language,
							label:
								LOCALES.find((locale) => locale.id === language)?.label ??
								translator.t("profile.language.auto"),
						}))}
					/>
				</Setting>
				<Setting
					title={translator.t("profile.zone")}
					hint={translator.t("profile.zone.note")}
					note={notes.time_zone}
					{...read}
				>
					<TimeZoneField
						value={shared.time_zone}
						blocked={busy}
						onChange={(zone) => save("time_zone", zone)}
					/>
				</Setting>
			</Section>
			<Section
				title={translator.t("profile.device")}
				note={translator.t("profile.device.note")}
			>
				<Setting
					title={translator.t("appearance.view")}
					hint={translator.t("appearance.view.note")}
					note={notes.view}
					here
				>
					<Segmented
						label={translator.t("appearance.view")}
						value={profile.view}
						onChange={setView}
						choices={SYNC_VIEWS.map((view) => ({
							value: view,
							label: translator.t(`view.${view}`),
							icon: VIEW_ICONS[view],
						}))}
					/>
				</Setting>
			</Section>
		</>
	);
}
