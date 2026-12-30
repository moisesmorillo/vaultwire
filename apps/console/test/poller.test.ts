import type { ApiResult } from "@console/api";
import { Poller, type PollerState } from "@console/poller";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A load double: each call waits until the test settles it. */
function loader() {
	const pending: Array<(result: ApiResult<number>) => void> = [];
	const load = vi.fn(
		() =>
			new Promise<ApiResult<number>>((resolve) => {
				pending.push(resolve);
			}),
	);
	/** Settle the oldest open load and let its handlers run. */
	const settle = async (result: ApiResult<number>) => {
		pending.shift()?.(result);
		await vi.advanceTimersByTimeAsync(0);
	};
	return { load, settle, open: () => pending.length };
}

/** Make a poller with a visibility switch and a record of its states. */
function setup(interval = 10_000) {
	const source = loader();
	const states: PollerState<number>[] = [];
	let visible = true;
	const poller = new Poller<number>({
		load: source.load,
		interval,
		isVisible: () => visible,
		onChange: (state) => states.push(state),
	});
	return {
		...source,
		poller,
		states,
		last: () => states.at(-1),
		show: (value: boolean) => {
			visible = value;
			poller.visibilityChanged();
		},
	};
}

describe("screen poller", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("loads at the start, then one time for each interval after an answer", async () => {
		const test = setup();
		test.poller.start();
		expect(test.load).toHaveBeenCalledTimes(1);
		expect(test.poller.state).toMatchObject({ data: null, loading: true });
		await test.settle({ ok: true, data: 1 });
		expect(test.last()).toEqual({
			data: 1,
			failure: null,
			loading: false,
			loadedAt: Date.parse("2026-01-01T00:00:00.000Z"),
		});
		await vi.advanceTimersByTimeAsync(9_999);
		expect(test.load).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(test.load).toHaveBeenCalledTimes(2);
	});

	it("does not start a request while one is open", async () => {
		const test = setup();
		test.poller.start();
		await vi.advanceTimersByTimeAsync(60_000);
		void test.poller.refresh();
		void test.poller.refresh();
		expect(test.load).toHaveBeenCalledTimes(1);
		expect(test.open()).toBe(1);
		await test.settle({ ok: true, data: 1 });
		// The refresh that arrived during the open request runs one time after it.
		expect(test.load).toHaveBeenCalledTimes(2);
		await test.settle({ ok: true, data: 2 });
		expect(test.load).toHaveBeenCalledTimes(2);
		expect(test.last()?.data).toBe(2);
	});

	it("resolves a refresh only after data newer than the call arrived", async () => {
		const test = setup();
		test.poller.start();
		let done = false;
		void test.poller.refresh().then(() => {
			done = true;
		});
		await test.settle({ ok: true, data: 1 });
		expect(done).toBe(false);
		await test.settle({ ok: true, data: 2 });
		expect(done).toBe(true);
	});

	it("stops while the tab is hidden and loads at once when stale data shows again", async () => {
		const test = setup();
		test.poller.start();
		await test.settle({ ok: true, data: 1 });
		test.show(false);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(test.load).toHaveBeenCalledTimes(1);
		test.show(true);
		expect(test.load).toHaveBeenCalledTimes(2);
		await test.settle({ ok: true, data: 2 });
		test.show(false);
		await vi.advanceTimersByTimeAsync(2_000);
		test.show(true);
		// The data is 2 seconds old, so the poller waits for the rest of the interval.
		expect(test.load).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(8_000);
		expect(test.load).toHaveBeenCalledTimes(3);
	});

	it("keeps the last data when a later load fails, and keeps polling", async () => {
		const test = setup();
		test.poller.start();
		await test.settle({ ok: true, data: 1 });
		await vi.advanceTimersByTimeAsync(10_000);
		await test.settle({ ok: false, failure: { kind: "offline" } });
		expect(test.last()).toMatchObject({
			data: 1,
			failure: { kind: "offline" },
			loading: false,
		});
		await vi.advanceTimersByTimeAsync(10_000);
		await test.settle({ ok: true, data: 3 });
		expect(test.last()).toMatchObject({ data: 3, failure: null });
	});

	it("stops polling when the session ended", async () => {
		const test = setup();
		test.poller.start();
		await test.settle({ ok: false, failure: { kind: "session" } });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(test.load).toHaveBeenCalledTimes(1);
	});

	it("ignores an answer that arrives after the stop and starts no timer", async () => {
		const test = setup();
		test.poller.start();
		test.poller.stop();
		const count = test.states.length;
		await test.settle({ ok: true, data: 1 });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(test.states).toHaveLength(count);
		expect(test.load).toHaveBeenCalledTimes(1);
	});

	it("loads one time only without an interval", async () => {
		const test = setup(0);
		test.poller.start();
		await test.settle({ ok: true, data: 1 });
		await vi.advanceTimersByTimeAsync(600_000);
		expect(test.load).toHaveBeenCalledTimes(1);
		void test.poller.refresh();
		expect(test.load).toHaveBeenCalledTimes(2);
	});
});
