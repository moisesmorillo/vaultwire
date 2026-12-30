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

/** Parts that a poller needs. */
export interface PollerOptions<T> {
	/** Load the data of the screen. It must not throw. */
	load(): Promise<ApiResult<T>>;
	/** Milliseconds between the end of a load and the next one. Zero or less loads one time. */
	interval: number;
	/** Tell if the tab is visible now. */
	isVisible(): boolean;
	/** Receive each new state. */
	onChange(state: PollerState<T>): void;
	/** Data that the screen already shows. The first load then replaces it without a gap. */
	initial?: PollerState<T>;
}

/** Loads the data of one screen and keeps it current. */
export class Poller<T> {
	/** Current state. */
	state: PollerState<T> = {
		data: null,
		failure: null,
		loading: false,
		loadedAt: null,
	};
	private readonly options: PollerOptions<T>;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private open: Promise<void> | null = null;
	private again: Promise<void> | null = null;
	private running = false;

	/** Keep the options and the initial data. Nothing loads before `start`. */
	constructor(options: PollerOptions<T>) {
		this.options = options;
		if (options.initial)
			this.state = { ...options.initial, failure: null, loading: false };
	}

	/** Start: load now and keep the data current. */
	start(): void {
		this.running = true;
		void this.refresh();
	}

	/** Stop: cancel the timer and ignore the answer of an open request. */
	stop(): void {
		this.running = false;
		this.clearTimer();
	}

	/**
	 * Load data that is newer than this call. With no open request, one starts now. With an open
	 * request, one more starts after it ends, because the open one can hold older data. Calls
	 * that arrive during the same open request share that one later request.
	 */
	refresh(): Promise<void> {
		if (!this.open) {
			this.clearTimer();
			this.open = this.run();
			return this.open;
		}
		this.again ??= this.open.then(() => {
			this.again = null;
			return this.refresh();
		});
		return this.again;
	}

	/** Tell the poller that the tab changed between visible and hidden. */
	visibilityChanged(): void {
		if (!this.running) return;
		if (!this.options.isVisible()) {
			this.clearTimer();
			return;
		}
		if (this.open || this.timer !== null) return;
		this.schedule();
	}

	/** Run one load and publish its states. */
	private async run(): Promise<void> {
		this.publish({ ...this.state, loading: true });
		const result = await this.options.load();
		this.open = null;
		if (!this.running) return;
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
		if (!this.again) this.schedule();
	}

	/**
	 * Set the timer of the next load. No timer runs while the tab is hidden, without an interval,
	 * and after the session ended, because a request cannot succeed before a new sign-in.
	 */
	private schedule(): void {
		this.clearTimer();
		const { interval } = this.options;
		if (!this.running || interval <= 0 || !this.options.isVisible()) return;
		if (this.state.failure?.kind === "session") return;
		const age =
			this.state.failure === null && this.state.loadedAt !== null
				? Date.now() - this.state.loadedAt
				: 0;
		const wait = interval - age;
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
