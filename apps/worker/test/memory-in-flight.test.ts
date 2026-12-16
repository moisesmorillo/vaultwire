import { MemoryInFlight } from "@worker/application/memory-in-flight";
import { describe, expect, it } from "vitest";

describe("MemoryInFlight", () => {
	/** Take `count` read slots. */
	function takeReads(slots: MemoryInFlight, count: number) {
		return Array.from({ length: count }, () => slots.tryAcquire("read"));
	}

	it("admits eight reads and denies the ninth at once", () => {
		const slots = new MemoryInFlight();
		const held = takeReads(slots, 8);
		expect(held).not.toContain(null);
		expect(slots.tryAcquire("read")).toBeNull();
		held[0]?.();
		expect(slots.tryAcquire("read")).not.toBeNull();
	});

	it("admits one capture, independent of the reads", () => {
		const slots = new MemoryInFlight();
		takeReads(slots, 8);
		const capture = slots.tryAcquire("capture");
		expect(capture).not.toBeNull();
		expect(slots.tryAcquire("capture")).toBeNull();
		capture?.();
		expect(slots.tryAcquire("capture")).not.toBeNull();
	});

	it("releases a slot once, even when the release runs twice", () => {
		const slots = new MemoryInFlight();
		const [first] = takeReads(slots, 8);
		first?.();
		first?.();
		expect(slots.tryAcquire("read")).not.toBeNull();
		expect(slots.tryAcquire("read")).toBeNull();
	});
});
