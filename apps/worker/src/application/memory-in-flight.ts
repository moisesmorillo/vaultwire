/**
 * Per-vault in-flight limit of memory work (agent-memory spec, "Resource and release gates"):
 * at most two memory reads and one capture at the same time. The limit is independent of the
 * vault read and write slots. A request that finds no free slot is denied at once with
 * `429 admission_limited`. Nothing queues.
 */

/** Kind of memory work that holds a slot: a recall (`read`) or a capture. */
export type MemoryInFlightKind = "read" | "capture";

/** Slots per kind. */
const MEMORY_IN_FLIGHT_LIMITS: Readonly<Record<MemoryInFlightKind, number>> =
	Object.freeze({ read: 2, capture: 1 });

/**
 * In-memory slot counters of one Vault instance. The counters live only as long as the instance.
 * A restart starts at zero, which is correct because the work of the old instance ended with it.
 */
export class MemoryInFlight {
	/** Held slots per kind. */
	private readonly held: Record<MemoryInFlightKind, number> = {
		read: 0,
		capture: 0,
	};

	/**
	 * Take one slot of `kind`. Returns the release function, or `null` when every slot of the kind
	 * is held. The release frees the slot once. A second call of the same release does nothing.
	 */
	tryAcquire(kind: MemoryInFlightKind): (() => void) | null {
		if (this.held[kind] >= MEMORY_IN_FLIGHT_LIMITS[kind]) return null;
		this.held[kind] += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.held[kind] -= 1;
		};
	}
}
