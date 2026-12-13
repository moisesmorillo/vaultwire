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
	/** Session that received the callback. */
	target: "owner" | "device";
	/** Completion of the callback in that session. */
	completion: Promise<void>;
}

/**
 * Routes one `obsidian://vaultwire/callback` call. Device enrollment and the owner consent share
 * this callback URI, because the Worker gives the owner scope only to plugin-callback clients.
 * The owner session gets the callback only when its pending state matches. Every other callback
 * goes to the device session as before, so an owner consent never blocks device enrollment.
 * Returns `null` when no session exists.
 */
export function routeAuthorizationCallback(
	params: Record<string, string>,
	sessions: {
		owner: OwnerCallbackTarget | null;
		device: CallbackTarget | null;
	},
): RoutedCallback | null {
	if (sessions.owner?.claims(params))
		return { target: "owner", completion: sessions.owner.callback(params) };
	if (sessions.device)
		return { target: "device", completion: sessions.device.callback(params) };
	return null;
}
