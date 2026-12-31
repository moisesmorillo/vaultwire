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
	/**
	 * Load data that is newer than this call. The promise gives `true` when that load gave data,
	 * and `false` when it failed or did not run.
	 */
	refresh(): Promise<boolean>;
	/** Give the newest state of the data, also before the screen rendered it. */
	peek(): PollerState<T>;
	/**
	 * Tell if the data that shows now came, without a later failure, from a load that started
	 * after the order number `sequence`.
	 */
	loadedAfter(sequence: number): boolean;
	/** Make sure that a load that starts after the order number `sequence` runs. */
	refreshAfter(sequence: number): void;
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
	load: (signal: AbortSignal) => Promise<ApiResult<T>>,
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
			load: (signal) => loadRef.current(signal),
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
		() => pollerRef.current?.refresh() ?? Promise.resolve(false),
		[],
	);
	const peek = useCallback(() => pollerRef.current?.state ?? last.current, []);
	const loadedAfter = useCallback((sequence: number) => {
		const poller = pollerRef.current;
		return (
			poller !== null &&
			poller.state.failure === null &&
			(poller.dataSequence ?? 0) > sequence
		);
	}, []);
	const refreshAfter = useCallback((sequence: number) => {
		const poller = pollerRef.current;
		if (poller && (poller.openSequence ?? 0) <= sequence) void poller.refresh();
	}, []);
	const current =
		held.key === key
			? held.state
			: keep && held.state.data !== null
				? { ...held.state, failure: null, loading: true }
				: EMPTY;
	return { state: current, refresh, peek, loadedAfter, refreshAfter };
}

/** Changes of one resource: which one runs, and why the last one failed. */
export interface Changes {
	/** Id of the change that runs now. `null` when none runs. */
	readonly pending: string | null;
	/** Id and failure of the last change that failed. `null` after a success or `clear`. */
	readonly failed: { readonly id: string; readonly failure: ApiFailure } | null;
	/**
	 * True after a change with an unknown result, until a read that started after the change
	 * ended gave data. The screen then shows facts that are newer than the change, and the owner
	 * can decide again.
	 */
	readonly unverified: boolean;
	/** True while a change runs or the result of one is not verified. No change can start. */
	readonly busy: boolean;
	/**
	 * Run one change and give its result. While `busy` is true, another call does nothing and
	 * gives `null`, so a double click sends one request. After a result of kind `unknown`, the
	 * hook reads the live data again, and `busy` stays true until that read gives data.
	 */
	run<T>(
		id: string,
		change: () => Promise<ApiResult<T>>,
	): Promise<ApiResult<T> | null>;
	/** Forget the last failure. */
	clear(): void;
}

/**
 * Follow the changes of one resource. The state lives in the change store of the application,
 * not in the screen, so it stays when the screen leaves and returns: a change that still runs
 * keeps the controls blocked, and an unknown result keeps them blocked until `live` gives data
 * from a read that started after the change ended. `resource` names what the changes act on.
 * `live` is the data of that resource.
 */
export function useChanges(live: Live<unknown>, resource: string): Changes {
	const { changes: store } = useConsole();
	const owner = useRef<object>({}).current;
	const [, render] = useState(0);
	const area = store.read(resource);
	const liveRef = useRef(live);
	liveRef.current = live;
	const areaRef = useRef(area);
	areaRef.current = area;
	useEffect(() => {
		/** Render the view with the new state. */
		const changed = () => render((count) => count + 1);
		const stop = store.subscribe(resource, changed);
		// A change can end between the render and this subscription.
		if (store.read(resource) !== areaRef.current) changed();
		return () => {
			stop();
			store.leave(resource);
		};
	}, [store, resource]);
	const { doubt, failed, settled } = area;
	const verified = doubt === null || live.loadedAfter(doubt);
	useEffect(() => {
		if (doubt === null) return;
		if (verified) store.verify(resource, doubt);
		else liveRef.current.refreshAfter(doubt);
	}, [store, resource, doubt, verified]);
	useEffect(() => {
		if (failed) store.markSeen(resource);
	}, [store, resource, failed]);
	// A change of another view of this resource ended: this view shows data from before it.
	const seenSettled = useRef(settled);
	useEffect(() => {
		if (settled === seenSettled.current) return;
		seenSettled.current = settled;
		const current = store.read(resource);
		if (current.owner !== owner && current.doubt === null)
			void liveRef.current.refresh();
	}, [store, resource, settled, owner]);
	const run = useCallback(
		<T>(id: string, change: () => Promise<ApiResult<T>>) =>
			store.run(resource, owner, id, change),
		[store, resource, owner],
	);
	const clear = useCallback(() => store.clear(resource), [store, resource]);
	const unverified = !verified;
	return {
		pending: area.pending,
		failed,
		unverified,
		busy: area.pending !== null || unverified,
		run,
		clear,
	};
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
