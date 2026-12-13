/** Most owner consent states that the plugin keeps. The oldest goes first. */
const RECENT_OWNER_CONSENTS_MAX = 8;

/** One session that can complete an authorization callback. */
interface CallbackTarget {
	/** Completes the callback. Rejects with a fixed error on any failure. */
	callback(params: Record<string, string>): Promise<void>;
}

/** The owner session, which also reports whether a callback is its own. */
interface OwnerCallbackTarget extends CallbackTarget {
	/** Returns `true` only for the state of its pending owner consent. */
	claims(params: Record<string, string>): boolean;
}

/** Session that received one callback, and the completion of that callback. */
export interface RoutedCallback {
	/**
	 * Receiver of the callback. `stale_owner` is a late callback of an owner consent that no
	 * session claims now. The router drops it, and its completion rejects. `duplicate_owner` is a
	 * second callback of an owner consent that completed. The router drops it, and its completion
	 * resolves, so the plugin shows no notice.
	 */
	target: "owner" | "device" | "stale_owner" | "duplicate_owner";
	/** Completion of the callback in that session. */
	completion: Promise<void>;
}

/**
 * States of recent owner consents, kept in memory for one plugin lifecycle and shared by every
 * owner session. Each state expires with its consent. The list holds at most
 * `RECENT_OWNER_CONSENTS_MAX` states. A state is random and holds no secret.
 */
export class RecentOwnerConsents {
	/** Expiry in Unix milliseconds of each state, in insertion order. */
	private readonly expiries = new Map<string, number>();
	/** States whose owner callback completed. Each also stays in `expiries` until it expires. */
	private readonly used = new Set<string>();

	/** Binds the list to a clock in Unix milliseconds. */
	constructor(private readonly now: () => number = Date.now) {}

	/** Records one owner consent state until `expiresAt`. Removes the oldest state past the limit. */
	remember(state: string, expiresAt: number): void {
		this.prune();
		this.expiries.delete(state);
		this.expiries.set(state, expiresAt);
		while (this.expiries.size > RECENT_OWNER_CONSENTS_MAX) {
			const oldest = this.expiries.keys().next().value;
			if (oldest === undefined) break;
			this.expiries.delete(oldest);
			this.used.delete(oldest);
		}
	}

	/**
	 * Moves one state out of the pending owner consents after its callback completed. Until the
	 * state expires, the router drops each duplicate of that callback without a notice.
	 */
	markUsed(state: string): void {
		if (this.expiries.has(state)) this.used.add(state);
	}

	/** Returns `true` when the callback of this unexpired state completed. */
	isUsed(state: string): boolean {
		this.prune();
		return this.used.has(state);
	}

	/** Returns `true` when `state` belongs to an owner consent that has not expired. */
	recognizes(state: string): boolean {
		this.prune();
		return state.length > 0 && this.expiries.has(state);
	}

	/** Removes every expired state. */
	private prune(): void {
		const now = this.now();
		for (const [state, expiresAt] of this.expiries)
			if (now >= expiresAt) {
				this.expiries.delete(state);
				this.used.delete(state);
			}
	}
}

/**
 * Routes one `obsidian://vaultwire/callback` call. Device enrollment and the owner consent share
 * this callback URI, because the Worker gives the owner scope only to plugin-callback clients.
 * The owner session gets the callback only when its pending state matches. The router drops a
 * late callback of an older owner consent (a replaced approval, a closed view, another server).
 * The device session never sees it. Every other callback goes to the device session as before, so an
 * owner consent never blocks device enrollment. Returns `null` when no session exists.
 */
export function routeAuthorizationCallback(
	params: Record<string, string>,
	sessions: {
		owner: OwnerCallbackTarget | null;
		device: CallbackTarget | null;
		recentOwnerStates: RecentOwnerConsents;
	},
): RoutedCallback | null {
	const state = typeof params.state === "string" ? params.state : "";
	if (sessions.owner?.claims(params))
		return {
			target: "owner",
			completion: sessions.owner
				.callback(params)
				.then(() => sessions.recentOwnerStates.markUsed(state)),
		};
	if (sessions.recentOwnerStates.isUsed(state))
		return { target: "duplicate_owner", completion: Promise.resolve() };
	if (sessions.recentOwnerStates.recognizes(state))
		return {
			target: "stale_owner",
			completion: Promise.reject(
				new Error("Owner approval is no longer pending"),
			),
		};
	if (sessions.device)
		return { target: "device", completion: sessions.device.callback(params) };
	return null;
}
