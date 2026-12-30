/**
 * Services that every screen of the console shares: the API client, the current route, the
 * session facts, the appearance preferences and the status message.
 * @packageDocumentation
 */
import type { ConsoleApi } from "@console/api";
import type { Preferences } from "@console/preferences";
import type { Route } from "@console/router";
import type { OwnerApiSession } from "@vaultwire/protocol";
import { createContext } from "preact";
import { useContext } from "preact/hooks";

/** Shared services of the console. */
export interface ConsoleServices {
	/** Client of the owner API. */
	readonly api: ConsoleApi;
	/** Facts of the service. `null` until the session read gives them. */
	readonly session: OwnerApiSession | null;
	/** Current place in the console. */
	readonly route: Route;
	/** Appearance preferences of this browser. */
	readonly preferences: Preferences;
	/** True when the window is at most 700 px wide. The inspector is then a dialog. */
	readonly narrow: boolean;
	/** Milliseconds between two loads of the visible screen. */
	readonly pollInterval: number;
	/** Go to a route. `replace` keeps the history entry count. */
	navigate(route: Route, options?: { replace?: boolean }): void;
	/** Show a short status message and announce it to assistive technology. */
	notify(message: string): void;
	/** Apply and keep new appearance preferences. */
	setPreferences(preferences: Preferences): void;
	/**
	 * Tell a new screen heading if it must take the focus. It is true one time after each
	 * navigation in the application, and false at the first load of the page.
	 */
	takeHeadingFocus(): boolean;
}

/** Context of the shared services. A screen outside the application has none. */
export const ConsoleContext = createContext<ConsoleServices | null>(null);

/** Give the shared services. Throws when a component renders outside the application. */
export function useConsole(): ConsoleServices {
	const services = useContext(ConsoleContext);
	if (!services) throw new Error("The console services are not available");
	return services;
}
