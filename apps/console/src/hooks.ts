/**
 * Hooks that connect a screen to its live data and to its changes.
 * @packageDocumentation
 */
import type { ApiFailure, ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { Poller, type PollerState } from "@console/poller";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

/** State before the first load of a screen. */
const EMPTY: PollerState<never> = {
	data: null,
	failure: null,
	loading: true,
	loadedAt: null,
};

/** Live data of a screen and the way to load it again. */
export interface Live<T> {
	/** Current data state. */
	readonly state: PollerState<T>;
	/** Load data that is newer than this call. */
	refresh(): Promise<void>;
}

/**
 * Keep the data of the visible screen current with one poller. `key` names what the screen
 * shows. A new key starts a new poller and drops the old data at once. With `keep`, the old data
 * stays visible until the new data arrives, so a list keeps its rows, focus and scroll position
 * while a detail of the same screen changes. The data must then say what it belongs to. The
 * poller stops while the tab is hidden and when the screen leaves.
 */
export function useLive<T>(
	key: string,
	load: () => Promise<ApiResult<T>>,
	keep = false,
): Live<T> {
	const { pollInterval } = useConsole();
	const loadRef = useRef(load);
	loadRef.current = load;
	const pollerRef = useRef<Poller<T> | null>(null);
	const [held, setHeld] = useState<{ key: string; state: PollerState<T> }>({
		key,
		state: EMPTY,
	});
	const last = useRef<PollerState<T>>(EMPTY);
	useEffect(() => {
		const poller = new Poller<T>({
			load: () => loadRef.current(),
			interval: pollInterval,
			isVisible: () => document.visibilityState !== "hidden",
			onChange: (state) => {
				last.current = state;
				setHeld({ key, state });
			},
			initial: keep && last.current.data !== null ? last.current : undefined,
		});
		pollerRef.current = poller;
		/** Tell the poller when the tab shows or hides. */
		const onVisibility = () => poller.visibilityChanged();
		document.addEventListener("visibilitychange", onVisibility);
		poller.start();
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			poller.stop();
			pollerRef.current = null;
		};
	}, [key, pollInterval, keep]);
	const refresh = useCallback(
		() => pollerRef.current?.refresh() ?? Promise.resolve(),
		[],
	);
	const current =
		held.key === key
			? held.state
			: keep && held.state.data !== null
				? { ...held.state, failure: null, loading: true }
				: EMPTY;
	return { state: current, refresh };
}

/** Changes of one screen area: which one runs, and why the last one failed. */
export interface Changes {
	/** Id of the change that runs now. `null` when none runs. */
	readonly pending: string | null;
	/** Id and failure of the last change that failed. `null` after a success or `clear`. */
	readonly failed: { readonly id: string; readonly failure: ApiFailure } | null;
	/**
	 * Run one change and give its result. While a change runs, another call does nothing and
	 * gives `null`, so a double click sends one request.
	 */
	run<T>(
		id: string,
		change: () => Promise<ApiResult<T>>,
	): Promise<ApiResult<T> | null>;
	/** Forget the last failure. */
	clear(): void;
}

/** Track the changes of one screen area. It sets no state after the area leaves. */
export function useChanges(): Changes {
	const [pending, setPending] = useState<string | null>(null);
	const [failed, setFailed] = useState<Changes["failed"]>(null);
	const busy = useRef(false);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const run = useCallback(
		async <T>(
			id: string,
			change: () => Promise<ApiResult<T>>,
		): Promise<ApiResult<T> | null> => {
			if (busy.current) return null;
			busy.current = true;
			setPending(id);
			setFailed(null);
			const result = await change();
			busy.current = false;
			if (!mounted.current) return result;
			setPending(null);
			if (!result.ok) setFailed({ id, failure: result.failure });
			return result;
		},
		[],
	);
	const clear = useCallback(() => setFailed(null), []);
	return { pending, failed, run, clear };
}

/** Tell if the window matches a media query, and follow its changes. */
export function useMedia(query: string): boolean {
	/** Read the match now. A window without media queries never matches. */
	const read = () =>
		typeof matchMedia === "function" ? matchMedia(query).matches : false;
	const [matches, setMatches] = useState(read);
	useEffect(() => {
		if (typeof matchMedia !== "function") return;
		const list = matchMedia(query);
		/** Keep the state equal to the media query. */
		const onChange = () => setMatches(list.matches);
		onChange();
		list.addEventListener("change", onChange);
		return () => list.removeEventListener("change", onChange);
	}, [query]);
	return matches;
}
