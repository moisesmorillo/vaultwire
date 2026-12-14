import { MemoryInFlight } from "@worker/application/memory-in-flight";
import { describe, expect, it } from "vitest";

describe("MemoryInFlight", () => {
	it("admits two reads and denies the third at once", () => {
		const slots = new MemoryInFlight();
		const first = slots.tryAcquire("read");
		const second = slots.tryAcquire("read");
		expect(first).not.toBeNull();
		expect(second).not.toBeNull();
		expect(slots.tryAcquire("read")).toBeNull();
		first?.();
		expect(slots.tryAcquire("read")).not.toBeNull();
	});

	it("admits one capture, independent of the reads", () => {
		const slots = new MemoryInFlight();
		slots.tryAcquire("read");
		slots.tryAcquire("read");
		const capture = slots.tryAcquire("capture");
		expect(capture).not.toBeNull();
		expect(slots.tryAcquire("capture")).toBeNull();
		capture?.();
		expect(slots.tryAcquire("capture")).not.toBeNull();
	});

	it("releases a slot once, even when the release runs twice", () => {
		const slots = new MemoryInFlight();
		const first = slots.tryAcquire("read");
		slots.tryAcquire("read");
		first?.();
		first?.();
		expect(slots.tryAcquire("read")).not.toBeNull();
		expect(slots.tryAcquire("read")).toBeNull();
	});
});
