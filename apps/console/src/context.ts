/**
 * Services that every screen of the console shares: the API client, the current route, the
 * session facts, the preferences of the owner and the status message.
 * @packageDocumentation
 */
import type { ApiFailure, ConsoleApi } from "@console/api";
import type { ChangeStore } from "@console/changes";
import type {
	Preferences,
	ProfileState,
	SharedField,
	SyncView,
} from "@console/preferences";
import type { Route } from "@console/router";
import type { OwnerApiSession, OwnerPreferences } from "@vaultwire/protocol";
import { createContext } from "preact";
import { useContext } from "preact/hooks";

/** Shared services of the console. */
export interface ConsoleServices {
	/** Client of the owner API. */
	readonly api: ConsoleApi;
	/** State of the changes, which stays while screens leave and return. */
	readonly changes: ChangeStore;
	/**
	 * Facts of the service. `null` until the session read gives them. `null` means unknown, never
	 * that a feature is off.
	 */
	readonly session: OwnerApiSession | null;
	/** Current place in the console. */
	readonly route: Route;
	/** What the console shows now: the applied theme, the language and the device view. */
	readonly preferences: Preferences;
	/** The preferences of the owner and the state of their load and of their changes. */
	readonly profile: ProfileState;
	/** True when the window is at most 700 px wide. */
	readonly narrow: boolean;
	/** Milliseconds between two loads of the visible screen. */
	readonly pollInterval: number;
	/**
	 * Go to a route. `replace` keeps the history entry count. `opened` marks the new entry as
	 * details that opened from the page before it, so a close can go back to that page.
	 */
	navigate(
		route: Route,
		options?: { replace?: boolean; opened?: boolean },
	): void;
	/** Show a short status message and announce it to assistive technology. */
	notify(message: string): void;
	/** Text of the status message that shows now. `null` when none shows. */
	readonly status: string | null;
	/** Count one modal dialog that opened (`1`) or closed (`-1`). */
	dialogChanged(delta: 1 | -1): void;
	/**
	 * Why the session facts are not known. `null` while the first read runs and after it gave
	 * the facts. The console then does not know if the deployment has agent memory.
	 */
	readonly sessionFailure: ApiFailure | null;
	/** Read the session facts again now. */
	retrySession(): void;
	/**
	 * Save one shared preference in the service at the revision that the console read. It does
	 * nothing while `profile.busy` is true. The result shows in `profile`. `observed` is the
	 * revision that the owner read when a control with a list opened: a change of another device
	 * after that read makes the service refuse the save.
	 */
	changePreference<Field extends SharedField>(
		field: Field,
		value: OwnerPreferences[Field],
		observed?: number,
	): void;
	/**
	 * Instant of the time zone offsets of the Profile, in milliseconds. `undefined` for the
	 * moment that the Profile opens.
	 */
	readonly zoneInstant: number | undefined;
	/** Keep the view of the device indicators in this browser. */
	setView(view: SyncView): void;
	/** Read the preferences of the service again now. */
	retryPreferences(): void;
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
