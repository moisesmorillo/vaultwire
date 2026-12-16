import { MemoryIndexSchedule } from "@worker/application/memory-index-schedule";
import { describe, expect, it } from "vitest";

/** Batch result without trouble and with work due at `dueAt`. */
const due = (dueAt: number | null) => ({ dueAt, trouble: false });

describe("MemoryIndexSchedule", () => {
	it("runs new work after one second, and five seconds after the last start", () => {
		const schedule = new MemoryIndexSchedule();
		expect(schedule.requestAt(10_000)).toBe(11_000);
		expect(schedule.start(11_000)).toBeNull();
		expect(schedule.requestAt(11_500)).toBe(16_000);
		expect(schedule.requestAt(15_900)).toBe(16_900);
	});

	it("gives a steady flow of captures at most one alarm per five seconds", () => {
		const schedule = new MemoryIndexSchedule();
		const starts: number[] = [];
		let alarm: number | null = null;
		for (let now = 0; now <= 60_000; now += 100) {
			if (alarm !== null && now >= alarm) {
				expect(schedule.start(now)).toBeNull();
				starts.push(now);
				alarm = schedule.finish(now, due(null));
			}
			if (now % 2_000 === 0)
				alarm = Math.min(
					alarm ?? Number.POSITIVE_INFINITY,
					schedule.requestAt(now),
				);
		}
		expect(starts.length).toBeLessThanOrEqual(13);
		expect(starts.length).toBeGreaterThanOrEqual(10);
	});

	it("continues a full batch after one second and keeps a later due time", () => {
		const schedule = new MemoryIndexSchedule();
		schedule.start(10_000);
		expect(schedule.finish(12_000, due(10_000))).toBe(13_000);
		expect(schedule.finish(12_000, due(600_000))).toBe(600_000);
		expect(schedule.finish(12_000, due(null))).toBeNull();
	});

	it("holds every batch and request for 60 seconds after trouble", () => {
		const schedule = new MemoryIndexSchedule();
		schedule.start(10_000);
		expect(schedule.finish(12_000, { dueAt: 10_000, trouble: true })).toBe(
			72_000,
		);
		expect(schedule.requestAt(13_000)).toBe(72_000);
		expect(schedule.start(71_999)).toBe(72_000);
		expect(schedule.start(72_000)).toBeNull();
		expect(schedule.requestAt(80_000)).toBe(81_000);
	});
});
