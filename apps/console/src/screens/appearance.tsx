/**
 * Appearance screen: the theme, the device view and the language. Each choice applies at once
 * and stays in this browser.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { createTranslator, useTranslator } from "@console/i18n";
import { type Preferences, SYNC_VIEWS } from "@console/preferences";
import { VIEW_ICONS } from "@console/screens/overview";
import { Heading, Icon, Section, Segmented } from "@console/ui";
import { LOCALES, THEMES } from "@vaultwire/ui";
import type { JSX } from "preact";

/** The appearance screen. */
export function AppearanceScreen(): JSX.Element {
	const { preferences, setPreferences, notify } = useConsole();
	const translator = useTranslator();
	/** Apply a change and confirm it in the language that is current after the change. */
	const save = (next: Preferences) => {
		setPreferences(next);
		notify(createTranslator(next.locale).t("appearance.saved"));
	};
	return (
		<>
			<Heading
				title={translator.t("appearance.title")}
				lead={translator.t("appearance.lead")}
			/>
			<Section title={translator.t("appearance.theme")}>
				<div class="vw-palette">
					{THEMES.map((theme) => (
						<button
							key={theme.id}
							type="button"
							class="vw-btn"
							aria-pressed={preferences.theme === theme.id}
							onClick={() => save({ ...preferences, theme: theme.id })}
						>
							<span class="vw-swatch" data-vw-theme={theme.id} />
							{theme.label}
						</button>
					))}
					<button
						type="button"
						class="vw-btn"
						aria-pressed={preferences.theme === null}
						onClick={() => save({ ...preferences, theme: null })}
					>
						<Icon name="theme" />
						<span class="vw-wrap">
							{translator.t("appearance.theme.system")}{" "}
							<small class="vw-theme-name">
								{translator.t("appearance.theme.system.note")}
							</small>
						</span>
					</button>
				</div>
			</Section>
			<Section
				title={translator.t("appearance.view")}
				note={translator.t("appearance.view.note")}
			>
				<Segmented
					label={translator.t("appearance.view")}
					value={preferences.view}
					onChange={(view) => save({ ...preferences, view })}
					choices={SYNC_VIEWS.map((view) => ({
						value: view,
						label: translator.t(`view.${view}`),
						icon: VIEW_ICONS[view],
					}))}
				/>
			</Section>
			<Section title={translator.t("appearance.language")}>
				<Segmented
					label={translator.t("appearance.language")}
					value={preferences.locale}
					onChange={(locale) => save({ ...preferences, locale })}
					choices={LOCALES.map((locale) => ({
						value: locale.id,
						label: locale.label,
					}))}
				/>
			</Section>
		</>
	);
}
