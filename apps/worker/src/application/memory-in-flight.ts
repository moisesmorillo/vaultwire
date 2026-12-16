/**
 * Per-vault in-flight limit of memory work (agent-memory spec, "Resource and release gates"):
 * at most eight memory reads and one capture at the same time. The limit is independent of the
 * vault read and write slots. A request that finds no free slot is denied at once with
 * `429 admission_limited`. Nothing queues.
 */

/** Kind of memory work that holds a slot: a recall (`read`) or a capture. */
export type MemoryInFlightKind = "read" | "capture";

/**
 * Slots per kind.
 *
 * - `read`: the owner runs several agent sessions in parallel, and each prompt starts a recall. So
 *   eight recalls run at the same time. Their memory is small. One recall reads at most 256 local
 *   vectors of 4 KiB, 1 MiB together. The comparison has no await, so two recalls never hold their
 *   vectors at the same time. Also all eight sets, 8 MiB, are 6 % of the 128 MB of an isolate.
 * - `capture`: one capture runs in one transaction without an await, so two captures never
 *   overlap. The slot is a guard for a later asynchronous step.
 */
const MEMORY_IN_FLIGHT_LIMITS: Readonly<Record<MemoryInFlightKind, number>> =
	Object.freeze({ read: 8, capture: 1 });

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
