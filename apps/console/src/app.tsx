/**
 * Root of the owner console application: it reads the route, loads the session facts, holds the
 * appearance preferences and shows the screen of the route inside the frame.
 * @packageDocumentation
 */
import type { ConsoleApi } from "@console/api";
import { ConsoleContext, type ConsoleServices } from "@console/context";
import { useMedia } from "@console/hooks";
import {
	createTranslator,
	TranslatorContext,
	useTranslator,
} from "@console/i18n";
import {
	type Preferences,
	readPreferences,
	savePreferences,
} from "@console/preferences";
import { parseRoute, type Route, routeHref } from "@console/router";
import { AppearanceScreen } from "@console/screens/appearance";
import { BackupsScreen } from "@console/screens/backups";
import { ClientsScreen } from "@console/screens/clients";
import { ImportScreen } from "@console/screens/import";
import { MeasurementsScreen } from "@console/screens/measurements";
import { MemoryScreen } from "@console/screens/memory";
import { OverviewScreen } from "@console/screens/overview";
import { RecordsScreen } from "@console/screens/records";
import { StorageScreen } from "@console/screens/storage";
import { Shell } from "@console/shell";
import { FailureState, Heading, Skeleton } from "@console/ui";
import type { OwnerApiSession } from "@vaultwire/protocol";
import type { JSX } from "preact";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "preact/hooks";

/** Milliseconds between two loads of the visible screen. */
export const POLL_INTERVAL = 15_000;

/** Milliseconds that a status message stays visible. */
const TOAST_MS = 6_000;

/** Media query of the window widths where the inspector is a dialog. */
const NARROW_QUERY = "(max-width: 700px)";

/** Properties of the application root. */
export interface AppProps {
	/** Client of the owner API. */
	api: ConsoleApi;
	/** Milliseconds between two loads of the visible screen. Tests set their own value. */
	pollInterval?: number;
}

/** Read the route of the current URL. */
function currentRoute(): Route {
	return parseRoute(location.pathname, location.search);
}

/** Give local storage, or `null` in a browser that blocks it. */
function storage(): Storage | null {
	try {
		return localStorage;
	} catch {
		return null;
	}
}

/** Screens that need to know if agent memory is on before they send a request. */
const MEMORY_SCREENS: readonly Route["screen"][] = [
	"overview",
	"memory",
	"records",
	"import",
];

/**
 * Show the screen of a route. A memory route without agent memory is the missing screen. While
 * `memory` is `null`, the session did not say yet, so a memory route waits and sends no request.
 */
function ScreenOf(props: {
	route: Route;
	memory: boolean | null;
}): JSX.Element {
	const { route } = props;
	const translator = useTranslator();
	if (props.memory === null && MEMORY_SCREENS.includes(route.screen))
		return <Skeleton />;
	switch (route.screen) {
		case "overview":
			return <OverviewScreen />;
		case "clients":
			return <ClientsScreen route={route} />;
		case "backups":
			return <BackupsScreen />;
		case "storage":
			return <StorageScreen />;
		case "measurements":
			return <MeasurementsScreen />;
		case "appearance":
			return <AppearanceScreen />;
		case "memory":
			if (props.memory) return <MemoryScreen />;
			break;
		case "records":
			if (props.memory)
				return <RecordsScreen key={route.scope} scope={route.scope} />;
			break;
		case "import":
			if (props.memory)
				return <ImportScreen key={route.project} project={route.project} />;
			break;
		case "missing":
			break;
	}
	return (
		<>
			<Heading title={translator.t("state.notFound.title")} />
			<p class="vw-empty">{translator.t("state.notFound.body")}</p>
		</>
	);
}

/** The application root. */
export function App(props: AppProps): JSX.Element {
	const { api } = props;
	const [route, setRoute] = useState<Route>(currentRoute);
	const [preferences, setLocal] = useState<Preferences>(() =>
		readPreferences(document, storage()),
	);
	const [session, setSession] = useState<OwnerApiSession | null>(null);
	const [sessionEnded, setSessionEnded] = useState(false);
	const [sessionRead, setSessionRead] = useState(false);
	const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
	const narrow = useMedia(NARROW_QUERY);
	const headingFocus = useRef(false);
	const screen = useRef(route.screen);
	screen.current = route.screen;
	const translator = useMemo(
		() => createTranslator(preferences.locale),
		[preferences.locale],
	);

	useEffect(() => {
		let live = true;
		void api.read<OwnerApiSession>("/session").then((result) => {
			if (!live) return;
			if (result.ok) setSession(result.data);
			else if (result.failure.kind === "session") setSessionEnded(true);
			setSessionRead(true);
		});
		return () => {
			live = false;
		};
	}, [api]);

	useEffect(() => {
		const onPop = () => {
			const next = currentRoute();
			headingFocus.current = next.screen !== screen.current;
			setRoute(next);
		};
		addEventListener("popstate", onPop);
		return () => removeEventListener("popstate", onPop);
	}, []);

	useEffect(() => {
		if (!toast) return;
		const timer = setTimeout(() => setToast(null), TOAST_MS);
		return () => clearTimeout(timer);
	}, [toast]);

	const navigate = useCallback<ConsoleServices["navigate"]>((next, options) => {
		const href = routeHref(next);
		if (options?.replace) history.replaceState(null, "", href);
		else {
			history.pushState(null, "", href);
			// A move inside one screen keeps the focus and the scroll position.
			if (next.screen !== screen.current) {
				headingFocus.current = true;
				scrollTo(0, 0);
			}
		}
		setRoute(next);
	}, []);
	const notify = useCallback(
		(text: string) => setToast({ id: Date.now(), text }),
		[],
	);
	const setPreferences = useCallback((next: Preferences) => {
		savePreferences(document, storage(), next);
		setLocal(next);
	}, []);
	const takeHeadingFocus = useCallback(() => {
		const take = headingFocus.current;
		headingFocus.current = false;
		return take;
	}, []);

	const services = useMemo<ConsoleServices>(
		() => ({
			api,
			session,
			route,
			preferences,
			narrow,
			pollInterval: props.pollInterval ?? POLL_INTERVAL,
			navigate,
			notify,
			setPreferences,
			takeHeadingFocus,
		}),
		[
			api,
			session,
			route,
			preferences,
			narrow,
			props.pollInterval,
			navigate,
			notify,
			setPreferences,
			takeHeadingFocus,
		],
	);

	useEffect(() => {
		document.title = translator.t("app.title");
	}, [translator]);

	return (
		<TranslatorContext.Provider value={translator}>
			<ConsoleContext.Provider value={services}>
				<Shell>
					{sessionEnded ? (
						<FailureState
							failure={{ kind: "session" }}
							retry={() => undefined}
							loading={false}
						/>
					) : (
						<ScreenOf
							key={route.screen}
							route={route}
							// Without session facts, a memory screen asks the API, which answers for itself.
							memory={
								session ? session.memory_enabled : sessionRead ? true : null
							}
						/>
					)}
				</Shell>
				<div
					class={toast ? "vw-toast" : "vw-sr"}
					role="status"
					aria-live="polite"
				>
					{toast?.text}
				</div>
			</ConsoleContext.Provider>
		</TranslatorContext.Provider>
	);
}
