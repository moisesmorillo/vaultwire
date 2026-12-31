/**
 * Frame of the console: the sidebar with the navigation, the header and the content area. At
 * 1050 px and below, the sidebar is a drawer that the menu button opens.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { useMedia } from "@console/hooks";
import { useTranslator } from "@console/i18n";
import type { Route, Screen } from "@console/router";
import type { TextKey } from "@console/texts";
import { Icon, Link } from "@console/ui";
import { findTheme, type IconName } from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** One entry of the navigation. */
interface NavEntry {
	/** Target of the entry. */
	route: Route;
	/** Screens that mark the entry as the current place. */
	screens: readonly Screen[];
	/** Text of the entry. */
	text: TextKey;
	/** Icon of the entry. */
	icon: IconName;
	/** Show the entry only when the deployment has agent memory. */
	memory?: boolean;
}

/** Entries of the navigation, in order. Each one opens a screen that exists. */
const NAV: readonly NavEntry[] = [
	{
		route: { screen: "overview" },
		screens: ["overview"],
		text: "nav.overview",
		icon: "home",
	},
	{
		route: { screen: "activity" },
		screens: ["activity"],
		text: "nav.activity",
		icon: "activity",
	},
	{
		route: { screen: "clients" },
		screens: ["clients"],
		text: "nav.clients",
		icon: "key",
	},
	{
		route: { screen: "measurements" },
		screens: ["measurements"],
		text: "nav.measurements",
		icon: "gauge",
	},
	{
		route: { screen: "backups" },
		screens: ["backups"],
		text: "nav.backups",
		icon: "archive",
	},
	{
		route: { screen: "storage" },
		screens: ["storage"],
		text: "nav.storage",
		icon: "database",
	},
	{
		route: { screen: "memory" },
		screens: ["memory", "records", "import"],
		text: "nav.memory",
		icon: "brain",
		memory: true,
	},
];

/** Media query of the window widths where the sidebar is a drawer. */
const DRAWER_QUERY = "(max-width: 1050px)";

/** Thin wave lines behind the navigation. They use the accent color at a low opacity. */
function Silk(): JSX.Element {
	return (
		<svg
			class="vw-silk"
			aria-hidden="true"
			preserveAspectRatio="none"
			viewBox="0 0 300 940"
			fill="none"
			stroke="currentColor"
			stroke-width="1"
		>
			<path opacity=".16" d="M-20 640C60 560 120 720 320 600" />
			<path opacity=".12" d="M-20 700C80 610 150 790 320 660" />
			<path opacity=".09" d="M-20 770C90 680 170 860 320 730" />
			<path opacity=".06" d="M-20 850C100 760 190 930 320 810" />
		</svg>
	);
}

/** The console frame around one screen. */
export function Shell(props: { children: ComponentChildren }): JSX.Element {
	const { route, session, sessionFailure, preferences } = useConsole();
	const translator = useTranslator();
	const isDrawer = useMedia(DRAWER_QUERY);
	const [open, setOpen] = useState(false);
	const menu = useRef<HTMLButtonElement>(null);
	const side = useRef<HTMLDivElement>(null);
	const shown = open && isDrawer;
	useEffect(() => {
		if (!shown) return;
		side.current?.querySelector<HTMLElement>("a,button")?.focus();
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("keydown", onKey);
			menu.current?.focus();
		};
	}, [shown]);
	const close = () => setOpen(false);
	const theme = findTheme(preferences.theme);
	// After a failed session read, memory is not known. The entry then stays, and its screen
	// says what happened. Only a session that says "off" removes it.
	const memoryEntry = session?.memory_enabled ?? sessionFailure !== null;
	const entries = NAV.filter((entry) => !entry.memory || memoryEntry);
	const current = NAV.find((entry) => entry.screens.includes(route.screen));
	const place = translator.t(
		route.screen === "appearance"
			? "nav.appearance"
			: (current?.text ?? "app.name"),
	);
	return (
		<div class={shown ? "is-drawer" : undefined}>
			<a class="vw-btn vw-btn--primary vw-skip" href="#vw-main">
				{translator.t("app.skip")}
			</a>
			<div class="vw-side" ref={side}>
				<Silk />
				<nav class="vw-rail" aria-label={translator.t("nav.label")}>
					<div class="vw-between">
						<span class="vw-brand">
							<i class="vw-mark" aria-hidden="true" />
							Vaultwire
						</span>
						<button
							type="button"
							class="vw-btn vw-btn--icon vw-only-mobile"
							aria-label={translator.t("nav.close")}
							onClick={close}
						>
							<Icon name="close" />
						</button>
					</div>
					{entries.map((entry) => (
						<Link
							key={entry.text}
							route={entry.route}
							class="vw-btn vw-nav-item"
							current={entry === current ? "page" : undefined}
							onGo={close}
						>
							<Icon name={entry.icon} />
							{translator.t(entry.text)}
						</Link>
					))}
					<div class="vw-spacer" />
					<Link
						route={{ screen: "appearance" }}
						class="vw-btn vw-nav-item vw-theme-button"
						current={route.screen === "appearance" ? "page" : undefined}
						onGo={close}
					>
						{theme ? (
							<span class="vw-swatch" data-vw-theme={theme.id} />
						) : (
							<Icon name="theme" />
						)}
						<span class="vw-wrap">
							{translator.t("nav.appearance")}{" "}
							<small class="vw-theme-name">
								{theme?.label ?? translator.t("appearance.theme.system")}
							</small>
						</span>
					</Link>
					{session ? (
						<dl class="vw-service" aria-label={translator.t("service.label")}>
							{session.service.host ? (
								<div>
									<dt>{translator.t("service.host")}</dt>
									<dd>{session.service.host}</dd>
								</div>
							) : null}
							<div>
								<dt>{translator.t("service.worker")}</dt>
								<dd>{session.service.worker_version}</dd>
							</div>
						</dl>
					) : null}
				</nav>
			</div>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the shade is a pointer shortcut. The close button and Escape do the same for the keyboard. */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: see the line above. */}
			<div class="vw-shade" onClick={close} />
			<div class="vw-main" inert={shown}>
				<header class="vw-header">
					<div class="vw-row">
						<button
							ref={menu}
							type="button"
							class="vw-btn vw-btn--icon vw-only-tablet"
							aria-label={translator.t("nav.open")}
							aria-expanded={shown}
							onClick={() => setOpen(true)}
						>
							<Icon name="menu" />
						</button>
						<p class="vw-crumb">
							<span class="vw-only-wide">{translator.t("app.name")} / </span>
							<b>{place}</b>
						</p>
					</div>
				</header>
				<main id="vw-main" class="vw-content" tabIndex={-1}>
					{props.children}
				</main>
			</div>
		</div>
	);
}
