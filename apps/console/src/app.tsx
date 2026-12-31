/**
 * Root of the owner console application: it reads the route, loads the session facts, holds the
 * preferences of the owner and shows the screen of the route inside the frame.
 * @packageDocumentation
 */
import type { ApiFailure, ConsoleApi } from "@console/api";
import { ChangeStore } from "@console/changes";
import { ConsoleContext, type ConsoleServices } from "@console/context";
import { useMedia } from "@console/hooks";
import {
	createTranslator,
	TranslatorContext,
	useTranslator,
} from "@console/i18n";
import { boundedLoad, LOAD_TIME_LIMIT } from "@console/poller";
import { PreferenceStore, type Preferences } from "@console/preferences";
import {
	isRetiredPath,
	parseRoute,
	type Route,
	routeHref,
} from "@console/router";
import { ActivityScreen } from "@console/screens/activity";
import { BackupsScreen } from "@console/screens/backups";
import { ClientsScreen } from "@console/screens/clients";
import { ImportScreen } from "@console/screens/import";
import { MeasurementsScreen } from "@console/screens/measurements";
import { MemoryScreen } from "@console/screens/memory";
import { OverviewScreen } from "@console/screens/overview";
import { ProfileScreen } from "@console/screens/profile";
import { RecordsScreen } from "@console/screens/records";
import { StorageScreen } from "@console/screens/storage";
import { Shell } from "@console/shell";
import type { TextKey } from "@console/texts";
import {
	Button,
	FailureState,
	Heading,
	reload,
	Skeleton,
	watchInput,
} from "@console/ui";
import {
	type OwnerApiSession,
	OwnerApiSessionSchema,
} from "@vaultwire/protocol";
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

/** Milliseconds before the first new read of the session facts after a failed read. */
export const SESSION_RETRY = 5_000;

/** Largest factor of {@link SESSION_RETRY} after repeated failed reads. */
const SESSION_RETRY_MAX = 12;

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
	/** Milliseconds before the first new read of the session facts. Tests set their own value. */
	sessionRetry?: number;
	/** Most milliseconds of one read of the session facts. Tests set their own value. */
	sessionTimeLimit?: number;
	/**
	 * Instant of the time zone offsets of the Profile, in milliseconds. Tests set their own
	 * value. The default is the moment that the Profile opens.
	 */
	zoneInstant?: number;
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

/** Screens that exist only when the deployment has agent memory. */
const MEMORY_SCREENS: readonly Route["screen"][] = [
	"memory",
	"records",
	"import",
];

/** Title text of each screen, for the document title and the missing-facts state. */
const SCREEN_TITLES: Readonly<Record<Route["screen"], TextKey>> = {
	overview: "nav.overview",
	activity: "nav.activity",
	clients: "nav.clients",
	measurements: "nav.measurements",
	backups: "nav.backups",
	storage: "nav.storage",
	memory: "nav.memory",
	records: "records.title",
	import: "memory.import",
	profile: "nav.profile",
	missing: "state.notFound.title",
};

/** What the console knows about agent memory: on, off, or not known yet. */
type MemoryFact = boolean | null;

/**
 * Show the screen of a route. A memory route without agent memory is the missing screen. While
 * `memory` is `null`, the session did not say, so a memory route sends no request: it waits, or
 * it shows `failure` with a retry. Unknown is never shown as off.
 */
function ScreenOf(props: {
	route: Route;
	memory: MemoryFact;
	failure: ApiFailure | null;
	retry(): void;
}): JSX.Element {
	const { route } = props;
	const translator = useTranslator();
	// The overview waits for the first session read, so it does not load two times.
	if (props.memory === null && !props.failure && route.screen === "overview")
		return <Skeleton />;
	if (props.memory === null && MEMORY_SCREENS.includes(route.screen)) {
		if (!props.failure) return <Skeleton />;
		return (
			<>
				<Heading title={translator.t(SCREEN_TITLES[route.screen])} />
				<FailureState
					failure={props.failure}
					retry={props.retry}
					loading={false}
				/>
			</>
		);
	}
	switch (route.screen) {
		case "overview":
			return <OverviewScreen />;
		case "activity":
			return <ActivityScreen route={route} />;
		case "clients":
			return <ClientsScreen route={route} />;
		case "backups":
			return <BackupsScreen route={route} />;
		case "storage":
			return <StorageScreen />;
		case "measurements":
			return <MeasurementsScreen />;
		case "profile":
			return <ProfileScreen />;
		case "memory":
			if (props.memory) return <MemoryScreen tab={route.tab} />;
			break;
		case "records":
			if (props.memory)
				return <RecordsScreen key={route.scope} route={route} />;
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
	const pollInterval = props.pollInterval ?? POLL_INTERVAL;
	const store = useMemo(
		() =>
			new PreferenceStore({
				api,
				document,
				storage: storage(),
				interval: pollInterval,
			}),
		[api, pollInterval],
	);
	const [profile, setProfile] = useState(store.state);
	const [session, setSession] = useState<OwnerApiSession | null>(null);
	const [sessionFailure, setSessionFailure] = useState<ApiFailure | null>(null);
	const [sessionAttempt, setSessionAttempt] = useState(0);
	const sessionFailures = useRef(0);
	const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
	const [dialogs, setDialogs] = useState(0);
	const narrow = useMedia(NARROW_QUERY);
	const headingFocus = useRef(false);
	const screen = useRef(route.screen);
	screen.current = route.screen;
	// A new time zone, of the owner or of the device, makes a new translator, so each component
	// that shows a time renders again.
	const timeZone = profile.shared.time_zone;
	const translator = useMemo(
		() => createTranslator(profile.locale),
		[profile.locale, timeZone, profile.deviceZone],
	);
	const preferences = useMemo<Preferences>(
		() => ({
			theme: profile.shared.theme,
			locale: profile.locale,
			view: profile.view,
		}),
		[profile.shared.theme, profile.locale, profile.view],
	);

	useEffect(() => {
		setProfile(store.state);
		const forget = store.subscribe(() => setProfile(store.state));
		/** Read the preferences when the owner returns to this window. */
		const onFocus = () => void store.refresh();
		/** Tell the store when the tab shows or hides. */
		const onVisibility = () => store.visibilityChanged();
		addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onVisibility);
		store.start();
		return () => {
			forget();
			removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onVisibility);
			store.stop();
		};
	}, [store]);

	// A retired page URL opens its screen. The address bar then gets the URL of the screen.
	useEffect(() => {
		if (isRetiredPath(location.pathname))
			history.replaceState(history.state, "", routeHref(route));
	}, [route]);

	const changes = useMemo(() => new ChangeStore(), []);
	const sessionRetry = props.sessionRetry ?? SESSION_RETRY;
	const sessionTimeLimit = props.sessionTimeLimit ?? LOAD_TIME_LIMIT;
	const { zoneInstant } = props;
	// `sessionAttempt` starts a new read: the timer, the retry button and a tab that shows again.
	useEffect(() => {
		if (session) return;
		let live = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		/** Start one more read, when the tab is visible. */
		const again = () => {
			if (live && document.visibilityState !== "hidden")
				setSessionAttempt((count) => count + 1);
		};
		const controller = new AbortController();
		// A read that hangs ends at the time limit, as a screen load does. The retry then runs.
		void boundedLoad(
			(signal) => api.read("/session", OwnerApiSessionSchema, signal),
			controller,
			sessionTimeLimit,
		).then((result) => {
			if (!live) return;
			if (result.ok) {
				sessionFailures.current = 0;
				setSessionFailure(null);
				setSession(result.data);
				return;
			}
			setSessionFailure(result.failure);
			// A new sign-in is the only way to recover an ended session, and a page reload is the
			// only way to get a console of the server version.
			const final = ["session", "mismatch"].includes(result.failure.kind);
			if (final || sessionRetry <= 0) return;
			const factor = Math.min(2 ** sessionFailures.current, SESSION_RETRY_MAX);
			sessionFailures.current += 1;
			timer = setTimeout(again, sessionRetry * factor);
			document.addEventListener("visibilitychange", again);
		});
		return () => {
			live = false;
			controller.abort();
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", again);
		};
	}, [api, session, sessionAttempt, sessionRetry, sessionTimeLimit]);

	useEffect(() => watchInput(), []);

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
		const state = options?.opened ? { opened: true } : null;
		if (options?.replace) history.replaceState(state, "", href);
		else {
			history.pushState(state, "", href);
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
	const changePreference = useCallback<ConsoleServices["changePreference"]>(
		(field, value, observed) => void store.change(field, value, observed),
		[store],
	);
	const setView = useCallback<ConsoleServices["setView"]>(
		(view) => store.setView(view),
		[store],
	);
	const retryPreferences = useCallback(() => void store.refresh(), [store]);
	const dialogChanged = useCallback(
		(delta: 1 | -1) => setDialogs((count) => count + delta),
		[],
	);
	const retrySession = useCallback(() => {
		sessionFailures.current = 0;
		setSessionAttempt((count) => count + 1);
	}, []);
	const takeHeadingFocus = useCallback(() => {
		const take = headingFocus.current;
		headingFocus.current = false;
		return take;
	}, []);

	useEffect(
		() =>
			api.onWaiting?.(() =>
				setToast({ id: Date.now(), text: translator.t("change.waiting") }),
			),
		[api, translator],
	);

	const services = useMemo<ConsoleServices>(
		() => ({
			api,
			changes,
			session,
			route,
			preferences,
			profile,
			narrow,
			pollInterval,
			navigate,
			notify,
			status: toast?.text ?? null,
			dialogChanged,
			sessionFailure,
			retrySession,
			changePreference,
			setView,
			retryPreferences,
			takeHeadingFocus,
			zoneInstant,
		}),
		[
			api,
			changes,
			session,
			route,
			preferences,
			profile,
			narrow,
			pollInterval,
			navigate,
			notify,
			toast,
			dialogChanged,
			sessionFailure,
			retrySession,
			changePreference,
			setView,
			retryPreferences,
			takeHeadingFocus,
			zoneInstant,
		],
	);

	useEffect(() => {
		document.title = `${translator.t(SCREEN_TITLES[route.screen])} · ${translator.t("app.title")}`;
	}, [translator, route.screen]);

	const sessionEnded = sessionFailure?.kind === "session";
	const sessionMismatch = sessionFailure?.kind === "mismatch";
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
						<>
							{sessionFailure ? (
								<div class="vw-banner" role="status">
									<span class="vw-wrap">
										{translator.t(
											sessionMismatch ? "error.mismatch" : "session.unknown",
										)}
									</span>
									<Button
										class="vw-btn vw-btn--outline vw-push"
										onClick={sessionMismatch ? reload : retrySession}
									>
										{translator.t(
											sessionMismatch
												? "state.mismatch.reload"
												: "session.retry",
										)}
									</Button>
								</div>
							) : null}
							<ScreenOf
								key={route.screen}
								route={route}
								memory={session ? session.memory_enabled : null}
								failure={sessionFailure}
								retry={retrySession}
							/>
						</>
					)}
				</Shell>
				{/* An open modal dialog shows the message, because this region is then inert. */}
				<div
					class={toast && dialogs === 0 ? "vw-toast" : "vw-sr"}
					role="status"
					aria-live="polite"
				>
					{dialogs === 0 ? toast?.text : null}
				</div>
			</ConsoleContext.Provider>
		</TranslatorContext.Provider>
	);
}
