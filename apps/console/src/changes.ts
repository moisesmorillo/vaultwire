/**
 * State of the changes of the console, above the screens. A screen can leave while its change
 * runs. The state of that change stays here, by resource, so the screen that shows the resource
 * next knows that a change runs, that one failed, or that the result of one is unknown.
 * @packageDocumentation
 */
import type { ApiFailure, ApiResult } from "@console/api";
import { nextSequence } from "@console/poller";

/** What the console knows about the changes of one resource. */
export interface ChangeArea {
	/** Id of the change that runs now. `null` when none runs. */
	readonly pending: string | null;
	/** Id and failure of the last change that failed. `null` after a success or a clear. */
	readonly failed: { readonly id: string; readonly failure: ApiFailure } | null;
	/**
	 * Load order number at the end of a change with an unknown result. Only data of a load that
	 * started after it proves what the change did. `null` when no result is in doubt.
	 */
	readonly doubt: number | null;
	/** The view that started the last change. A view compares it with its own token. */
	readonly owner: object | null;
	/** Count of the changes that ended. A view reads new data when it increases. */
	readonly settled: number;
	/** True after a view showed `failed` to the owner. */
	readonly seen: boolean;
}

/** State of a resource without a change. */
const IDLE: ChangeArea = {
	pending: null,
	failed: null,
	doubt: null,
	owner: null,
	settled: 0,
	seen: false,
};

/**
 * The changes of all resources. One change runs for each resource. No change starts while one
 * runs or while the result of one is unknown.
 */
export class ChangeStore {
	private readonly areas = new Map<string, ChangeArea>();
	private readonly listeners = new Map<string, Set<() => void>>();

	/** Give the state of one resource. The object changes only when the state changes. */
	read(resource: string): ChangeArea {
		return this.areas.get(resource) ?? IDLE;
	}

	/** Call `listener` after each state change of `resource`. It gives the way to stop. */
	subscribe(resource: string, listener: () => void): () => void {
		const set = this.listeners.get(resource) ?? new Set();
		this.listeners.set(resource, set);
		set.add(listener);
		return () => {
			set.delete(listener);
		};
	}

	/**
	 * Run one change of `resource` and give its result. While a change runs or a result is
	 * unknown, the call does nothing and gives `null`, in each view of the resource, so a second
	 * click sends no second request. The state clears on every exit. A change function that
	 * throws counts as an unknown result, because it possibly sent the change.
	 */
	async run<T>(
		resource: string,
		owner: object,
		id: string,
		change: () => Promise<ApiResult<T>>,
	): Promise<ApiResult<T> | null> {
		const before = this.read(resource);
		if (before.pending !== null || before.doubt !== null) return null;
		this.set(resource, { ...before, pending: id, failed: null, owner });
		let result: ApiResult<T> = { ok: false, failure: { kind: "unknown" } };
		try {
			result = await change();
		} catch {
			// The default result says that the result is unknown.
		} finally {
			const unknown = !result.ok && result.failure.kind === "unknown";
			this.set(resource, {
				pending: null,
				failed: result.ok ? null : { id, failure: result.failure },
				doubt: unknown ? nextSequence() : null,
				owner,
				settled: before.settled + 1,
				seen: false,
			});
		}
		return result;
	}

	/**
	 * Release the guard of an unknown result. The caller saw data of a load that started after
	 * `doubt`. A later doubt stays.
	 */
	verify(resource: string, doubt: number): void {
		const area = this.read(resource);
		if (area.doubt === doubt) this.set(resource, { ...area, doubt: null });
	}

	/** Forget the last failure. The guard of an unknown result stays. */
	clear(resource: string): void {
		const area = this.read(resource);
		if (area.failed) this.set(resource, { ...area, failed: null });
	}

	/** Record that a view showed the failure to the owner. */
	markSeen(resource: string): void {
		const area = this.read(resource);
		if (area.failed && !area.seen)
			this.areas.set(resource, { ...area, seen: true });
	}

	/**
	 * A view of `resource` left. A failure that the owner saw goes with it. A failure that no
	 * view showed stays for the next view, and so do a running change and an unknown result.
	 */
	leave(resource: string): void {
		const area = this.read(resource);
		if (
			area.failed &&
			area.seen &&
			area.pending === null &&
			area.doubt === null
		)
			this.set(resource, { ...area, failed: null, seen: false });
	}

	/** Keep a state and tell the views of the resource. */
	private set(resource: string, area: ChangeArea): void {
		this.areas.set(resource, area);
		for (const listener of this.listeners.get(resource) ?? []) listener();
	}
}
