/**
 * Profile screen: the preferences that the service stores for the account (theme, language and
 * time zone), the view options that stay in this browser, and what the console knows about the
 * account. Each choice applies and saves at once. The screen has no save button.
 * @packageDocumentation
 */
import type { ApiFailure } from "@console/api";
import { useConsole } from "@console/context";
import { deviceTimeZone, knowsTimeZone } from "@console/format";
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
	findZones,
	searchText,
	UTC,
	type ZoneOption,
	zoneGroups,
	zoneOption,
} from "@console/zones";
import {
	OWNER_LANGUAGES,
	type OwnerPreferences,
	OwnerTimeZoneSchema,
} from "@vaultwire/protocol";
import { type IconName, LOCALES, THEMES } from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";
import {
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "preact/hooks";

/** Icon of each device view in the view control. */
const VIEW_ICONS: Readonly<Record<SyncView, IconName>> = {
	bars: "bars",
	compact: "rings",
	large: "ring",
};

/** Pixels of the list above an option that the keyboard scrolls up to: the region name shows. */
const LIST_LEAD = 34;

/** Pixels of the list below an option that the keyboard scrolls down to: the inner margin. */
const LIST_PAD = 6;

/** Name of the list entry that means the time zone of the device. No IANA name is empty. */
const DEVICE_OPTION = "";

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
 * The time zone control: one combobox with a list popup, after the WAI-ARIA combobox pattern.
 * Closed, the input shows the current choice. The focus or a text opens the list of the matches
 * by region, below the entries of the device time zone and of UTC. The focus stays in the input,
 * and `aria-activedescendant` names the option that the keyboard is on. A selection calls
 * `onChange` one time, with `null` for the device time zone, and closes the list. A blocked
 * control opens no list and calls nothing. A stored name that this browser does not know stays
 * in the list and shows a warning.
 */
function TimeZoneField(props: {
	value: string | null;
	blocked: boolean;
	onChange(value: string | null): void;
}): JSX.Element {
	const translator = useTranslator();
	const id = useId();
	const popup = useRef<HTMLDivElement>(null);
	// The text of the owner. `null` while the owner did not write: the input shows the choice.
	const [query, setQuery] = useState<string | null>(null);
	const [wanted, setWanted] = useState(false);
	const [active, setActive] = useState(0);
	// The offsets are those of the moment that the screen opened.
	const at = useMemo(() => Date.now(), []);
	const groups = useMemo(() => zoneGroups(at), [at]);
	const { value } = props;
	const name = value ?? DEVICE_OPTION;
	const device = deviceTimeZone();
	const deviceText = translator.t("profile.zone.device", { zone: device });
	const stored = value === null ? null : zoneOption(value, at);
	const head: ZoneOption[] = [
		{
			name: DEVICE_OPTION,
			offset: null,
			label: deviceText,
			// The search compares the words of the entry and not the name of the device time zone,
			// which has its own entry below.
			search: searchText(translator.t("profile.zone.device", { zone: "" })),
			city: 0,
			tail: 0,
		},
		zoneOption(UTC, at),
	];
	if (
		stored &&
		value !== UTC &&
		!groups.some((group) => group.zones.some((zone) => zone.name === value))
	)
		head.push(stored);
	const sections = findZones(
		[{ region: "", zones: head }, ...groups],
		query ?? "",
	);
	const shown = sections.flatMap((section) => section.zones);
	const open = wanted && !props.blocked;
	// The height of the list follows the count of its options.
	const count = shown.length;
	const label = stored ? stored.label : deviceText;

	// An open list is inside the window, also on a phone: the page scrolls when it must. The
	// active option is in the visible part of the list. Both run again for a new count of
	// options, which changes the height of the list and the place of each option.
	useLayoutEffect(() => {
		const box = popup.current;
		if (!open || !box) return;
		box.scrollIntoView?.({ block: "nearest" });
		const option =
			count > 0 ? document.getElementById(`${id}-${active}`) : null;
		if (!option) return;
		const top = option.offsetTop;
		const bottom = top + option.offsetHeight;
		if (top < box.scrollTop) box.scrollTop = top - LIST_LEAD;
		else if (bottom > box.scrollTop + box.clientHeight)
			box.scrollTop = bottom - box.clientHeight + LIST_PAD;
	}, [open, active, id, count]);
	// A list that a block closed stays closed after the block ends.
	useEffect(() => {
		if (props.blocked) {
			setWanted(false);
			setQuery(null);
		}
	}, [props.blocked]);

	/** Close the list and show the current choice again. */
	const close = () => {
		setWanted(false);
		setQuery(null);
	};
	/** Open the list of each time zone, with the keyboard on the current choice. */
	const show = () => {
		if (open || props.blocked) return;
		setWanted(true);
		setQuery(null);
		setActive(
			Math.max(
				0,
				[...head, ...groups.flatMap((group) => group.zones)].findIndex(
					(zone) => zone.name === name,
				),
			),
		);
	};
	/** Save one entry of the list, unless it is the current choice, and close the list. */
	const select = (zone: ZoneOption | undefined) => {
		if (!zone || props.blocked) return;
		close();
		if (zone.name === name) return;
		if (zone.name === DEVICE_OPTION) props.onChange(null);
		else if (OwnerTimeZoneSchema.safeParse(zone.name).success)
			props.onChange(zone.name);
	};
	/** Do the key of the combobox pattern. A key of a closed list keeps its usual effect. */
	const onKey = (event: KeyboardEvent) => {
		const last = shown.length - 1;
		switch (event.key) {
			case "ArrowDown":
			case "ArrowUp": {
				event.preventDefault();
				if (!open) show();
				else if (event.key === "ArrowDown")
					setActive(active >= last ? 0 : active + 1);
				else setActive(active <= 0 ? last : active - 1);
				break;
			}
			case "Home":
			case "End":
				if (!open || last < 0) break;
				event.preventDefault();
				setActive(event.key === "Home" ? 0 : last);
				break;
			case "Enter":
				// Enter that ends a text composition is not a selection.
				if (!open || event.isComposing) break;
				event.preventDefault();
				select(shown[active]);
				break;
			case "Escape":
				if (!open) break;
				// The key closes the list only, not a thing around the control.
				event.preventDefault();
				event.stopPropagation();
				close();
				break;
			case "Tab":
				close();
				break;
			default:
		}
	};
	const none =
		open && shown.length === 0
			? translator.t("profile.zone.none", { query: (query ?? "").trim() })
			: null;
	let index = 0;
	return (
		<div class="vw-zone">
			<div class="vw-zone-box">
				<Icon name="search" />
				<input
					id={id}
					class="vw-input"
					type="text"
					role="combobox"
					aria-label={translator.t("profile.zone")}
					aria-autocomplete="list"
					aria-expanded={open && !none ? "true" : "false"}
					aria-controls={open && !none ? `${id}-list` : undefined}
					aria-activedescendant={
						open && shown[active] ? `${id}-${active}` : undefined
					}
					aria-disabled={props.blocked ? "true" : undefined}
					readOnly={props.blocked}
					autocomplete="off"
					autocapitalize="off"
					spellcheck={false}
					value={open ? (query ?? label) : label}
					onFocus={(event) => {
						// The first key then replaces the shown choice.
						event.currentTarget.select();
						show();
					}}
					onClick={show}
					onBlur={close}
					onKeyDown={onKey}
					onInput={(event) => {
						// A blocked input returns to the stored choice.
						if (props.blocked) {
							event.currentTarget.value = label;
							return;
						}
						setWanted(true);
						setQuery(event.currentTarget.value);
						setActive(0);
					}}
				/>
				{open ? (
					// biome-ignore lint/a11y/noStaticElementInteractions: the options are not focus targets. The keyboard works them from the input, after the combobox pattern.
					// biome-ignore lint/a11y/useKeyWithClickEvents: the key handler of the input selects the active option.
					<div
						ref={popup}
						class="vw-zone-pop"
						// A press in the list must not take the focus from the input.
						onMouseDown={(event) => event.preventDefault()}
						onClick={(event) => {
							const option =
								event.target instanceof Element
									? event.target.closest<HTMLElement>("[data-zone]")
									: null;
							if (option) select(shown[Number(option.dataset.zone)]);
						}}
					>
						{none ? (
							<p class="vw-zone-none">{none}</p>
						) : (
							<div
								id={`${id}-list`}
								role="listbox"
								aria-label={translator.t("profile.zone")}
							>
								{sections.map((section) => {
									const options = section.zones.map((zone) => {
										const at = index;
										index += 1;
										return (
											<div
												key={zone.name}
												id={`${id}-${at}`}
												role="option"
												tabIndex={-1}
												class={`vw-zone-opt${at === active ? " is-active" : ""}`}
												aria-selected={zone.name === name ? "true" : "false"}
												data-zone={at}
											>
												<span>
													{zone.name === DEVICE_OPTION ? zone.label : zone.name}
												</span>
												{zone.offset ? <small>{zone.offset}</small> : null}
											</div>
										);
									});
									if (!section.region) return options;
									const title = `${id}-${section.region}`;
									return (
										// biome-ignore lint/a11y/useSemanticElements: a fieldset is not a valid child of a listbox.
										<div
											key={section.region}
											role="group"
											aria-labelledby={title}
										>
											<div
												id={title}
												class="vw-zone-region"
												role="presentation"
											>
												{section.region}
											</div>
											{options}
										</div>
									);
								})}
							</div>
						)}
					</div>
				) : null}
			</div>
			{/* The region is always in the page, so assistive technology says a new text. */}
			<p class="vw-sr" role="status">
				{open
					? (none ?? translator.plural("profile.zone.count", shown.length))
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
