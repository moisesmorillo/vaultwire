/**
 * Live data of one screen. A poller owns one load function and runs it at the start, then one
 * time for each interval while the tab is visible. It never has two requests open.
 * @packageDocumentation
 */
import type { ApiFailure, ApiResult } from "@console/api";

/** What a screen knows about its data. */
export interface PollerState<T> {
	/** Last data that loaded. It stays when a later load fails. `null` before the first data. */
	readonly data: T | null;
	/** Failure of the last load. `null` after a load that gave data. */
	readonly failure: ApiFailure | null;
	/** True while a request is open. */
	readonly loading: boolean;
	/** Time of the last data, in milliseconds since the epoch. `null` before the first data. */
	readonly loadedAt: number | null;
}

/** Most milliseconds that one load can take. After that, the load counts as failed. */
export const LOAD_TIME_LIMIT = 20_000;

/** Largest factor of the interval after repeated failed loads. */
export const BACKOFF_MAX = 8;

/** Order number of the last event that this page counted. */
let sequence = 0;

/**
 * Give the next order number of this page. A load takes one when it starts, and a change with
 * an unknown result takes one when it ends. A load with a larger number than a change started
 * after that change ended, so its data shows what the change did.
 */
export function nextSequence(): number {
	sequence += 1;
	return sequence;
}

/**
 * Run one load with a time limit. A load past `limit` milliseconds stops through `controller`
 * and gives the offline failure. `load` must not throw.
 */
export function boundedLoad<T>(
	load: (signal: AbortSignal) => Promise<ApiResult<T>>,
	controller: AbortController,
	limit: number = LOAD_TIME_LIMIT,
): Promise<ApiResult<T>> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			controller.abort();
			resolve({ ok: false, failure: { kind: "offline" } });
		}, limit);
		void load(controller.signal).then((result) => {
			clearTimeout(timer);
			resolve(result);
		});
	});
}

/** Parts that a poller needs. */
export interface PollerOptions<T> {
	/** Load the data of the screen. It must not throw. `signal` stops the request. */
	load(signal: AbortSignal): Promise<ApiResult<T>>;
	/** Milliseconds between the end of a load and the next one. Zero or less loads one time. */
	interval: number;
	/** Tell if the tab is visible now. */
	isVisible(): boolean;
	/** Receive each new state. */
	onChange(state: PollerState<T>): void;
	/** Data that the screen already shows. The first load then replaces it without a gap. */
	initial?: PollerState<T>;
	/** Most milliseconds of one load. The default is {@link LOAD_TIME_LIMIT}. */
	timeLimit?: number;
}

/** One open load. */
interface OpenLoad {
	/** Stops the request. */
	readonly controller: AbortController;
	/** Order number of the start of the load. */
	readonly sequence: number;
	/** True when a later refresh asked for newer data, so this result must not show. */
	superseded: boolean;
	/** Settles when the load ended and its result was handled. `true` when its data shows. */
	done: Promise<boolean>;
}

/**
 * Loads the data of one screen and keeps it current. No load starts before `start`, after
 * `stop` or while the tab is hidden. A refresh in those states is kept as a need, and the load
 * runs when the tab shows again.
 */
export class Poller<T> {
	/** Current state. */
	state: PollerState<T> = {
		data: null,
		failure: null,
		loading: false,
		loadedAt: null,
	};
	/**
	 * Order number of the start of the load that gave the data. `null` before the first data of
	 * this poller: initial data from another poller has no number.
	 */
	dataSequence: number | null = null;
	private readonly options: PollerOptions<T>;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private open: OpenLoad | null = null;
	private again: Promise<boolean> | null = null;
	private running = false;
	/** True when a refresh waits for the tab to show. */
	private dirty = false;
	/** Count of failed loads since the last load that gave data. */
	private errors = 0;

	/** Keep the options and the initial data. Nothing loads before `start`. */
	constructor(options: PollerOptions<T>) {
		this.options = options;
		if (options.initial)
			this.state = { ...options.initial, failure: null, loading: false };
	}

	/** Start: load now when the tab is visible, and keep the data current. */
	start(): void {
		this.running = true;
		void this.refresh();
	}

	/** Stop: cancel the timer, stop the open request and ignore its answer. */
	stop(): void {
		this.running = false;
		this.dirty = false;
		this.clearTimer();
		this.open?.controller.abort();
	}

	/**
	 * Load data that is newer than this call. With no open request, one starts now. With an open
	 * request, one more starts after it ends, because the open one can hold older data, and the
	 * result of the open one does not show. Calls that arrive during the same open request share
	 * that one later request. A stopped poller does nothing. While the tab is hidden, the poller
	 * keeps the need and the promise resolves without a load. The promise gives `true` only when
	 * a load that started after this call gave data.
	 */
	refresh(): Promise<boolean> {
		if (!this.running) return Promise.resolve(false);
		if (this.open) {
			const open = this.open;
			open.superseded = true;
			this.again ??= open.done.then(() => {
				this.again = null;
				return this.refresh();
			});
			return this.again;
		}
		if (!this.options.isVisible()) {
			this.dirty = true;
			this.clearTimer();
			if (this.state.loading) this.publish({ ...this.state, loading: false });
			return Promise.resolve(false);
		}
		this.clearTimer();
		this.dirty = false;
		return this.run();
	}

	/** Tell the poller that the tab changed between visible and hidden. */
	visibilityChanged(): void {
		if (!this.running) return;
		if (!this.options.isVisible()) {
			this.clearTimer();
			return;
		}
		if (this.open || this.timer !== null) return;
		if (this.dirty) void this.refresh();
		else this.schedule();
	}

	/** Order number of the open load that can still show its data. `null` without one. */
	get openSequence(): number | null {
		return this.open && !this.open.superseded ? this.open.sequence : null;
	}

	/** Run one load and publish its states. */
	private run(): Promise<boolean> {
		const open: OpenLoad = {
			controller: new AbortController(),
			sequence: nextSequence(),
			superseded: false,
			done: Promise.resolve(false),
		};
		this.open = open;
		this.publish({ ...this.state, loading: true });
		open.done = boundedLoad(
			(signal) => this.options.load(signal),
			open.controller,
			this.options.timeLimit,
		).then((result) => {
			this.open = null;
			// A stopped poller shows nothing. A superseded result is older than the refresh that
			// asked for new data, and that refresh runs next.
			if (!this.running || open.superseded) return false;
			this.errors = result.ok ? 0 : this.errors + 1;
			if (result.ok) this.dataSequence = open.sequence;
			this.publish(
				result.ok
					? {
							data: result.data,
							failure: null,
							loading: false,
							loadedAt: Date.now(),
						}
					: { ...this.state, failure: result.failure, loading: false },
			);
			this.schedule();
			return result.ok;
		});
		return open.done;
	}

	/**
	 * Set the timer of the next load. No timer runs while the tab is hidden, without an interval,
	 * and after the session ended, because a request cannot succeed before a new sign-in. After a
	 * failed load the wait is the interval, and it doubles for each more failure in a row, up to
	 * {@link BACKOFF_MAX} intervals.
	 */
	private schedule(): void {
		this.clearTimer();
		const { interval } = this.options;
		if (!this.running || interval <= 0 || !this.options.isVisible()) return;
		if (this.state.failure?.kind === "session") return;
		const failed = this.state.failure !== null;
		const age =
			!failed && this.state.loadedAt !== null
				? Date.now() - this.state.loadedAt
				: 0;
		const wait = failed
			? interval * Math.min(2 ** Math.max(this.errors - 1, 0), BACKOFF_MAX)
			: interval - age;
		if (wait <= 0) {
			void this.refresh();
			return;
		}
		this.timer = setTimeout(() => {
			this.timer = null;
			void this.refresh();
		}, wait);
	}

	/** Cancel the timer of the next load. */
	private clearTimer(): void {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
	}

	/** Keep a state and give it to the owner. */
	private publish(state: PollerState<T>): void {
		this.state = state;
		this.options.onChange(state);
	}
}
