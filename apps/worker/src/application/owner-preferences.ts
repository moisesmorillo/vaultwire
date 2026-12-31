/**
 * Owner preferences that the service stores: theme, language and time zone. Each change is
 * conditional on the revision that the owner read, so a device with an old value never
 * overwrites the change of another device.
 * @packageDocumentation
 */
import {
	type OwnerPreferences,
	type OwnerPreferencesChangeRequest,
	type OwnerPreferencesWriteResult,
	OwnerTimeZoneSchema,
} from "@vaultwire/protocol";

/** Durable value of the preferences of one Vault. */
export interface OwnerPreferencesStore {
	/**
	 * Read the stored preferences. An absent value gives the defaults at revision 0. A stored
	 * value that does not decode gives the defaults at the stored revision. While the revision
	 * counter is unreadable, the read gives the defaults at revision 0. The read writes nothing
	 * and does not throw for bad data.
	 */
	read(): OwnerPreferences;
	/**
	 * Read the current value and store the result of `change` in one transaction. `null` from
	 * `change` stores nothing.
	 *
	 * @throws If the revision counter is unreadable. `change` does not run then and nothing is
	 * stored, because a change at a guessed revision could overwrite a newer value.
	 */
	update(change: (current: OwnerPreferences) => OwnerPreferences | null): void;
}

/** Preference operations of one Vault. The caller checks the owner before each call. */
export interface OwnerPreferencesGateway {
	/** Read the current preferences. It writes nothing. */
	read(): OwnerPreferences;
	/**
	 * Apply one change when `request.revision` is the stored revision. A stale revision and an
	 * unknown time zone store nothing.
	 *
	 * @throws If the store cannot read its revision counter. Nothing is stored then.
	 */
	write(request: OwnerPreferencesChangeRequest): OwnerPreferencesWriteResult;
}

/**
 * Tell if `name` is a time zone that this runtime can format. The name must have the form of
 * `OwnerTimeZoneSchema`, so an offset such as `+01:00` and a name with a space are refused. Then
 * `Intl.DateTimeFormat` must accept it, which is true for `UTC`, for each canonical IANA name and
 * for each alias that the runtime knows, for example `Asia/Kolkata`.
 */
export function isSupportedTimeZone(name: string): boolean {
	if (!OwnerTimeZoneSchema.safeParse(name).success) return false;
	try {
		new Intl.DateTimeFormat("en", { timeZone: name });
		return true;
	} catch {
		return false;
	}
}

/**
 * Give `preferences` with a time zone that the runtime knows. A stored name that a later runtime
 * no longer knows reads as `null`, the time zone of the device.
 */
function withKnownTimeZone(preferences: OwnerPreferences): OwnerPreferences {
	return preferences.time_zone === null ||
		isSupportedTimeZone(preferences.time_zone)
		? preferences
		: { ...preferences, time_zone: null };
}

/** Build the preference operations over `store`. */
export function createOwnerPreferences(
	store: OwnerPreferencesStore,
): OwnerPreferencesGateway {
	return {
		/** Read the stored value with a time zone that the runtime knows. */
		read: () => withKnownTimeZone(store.read()),
		/** Compare the revision and store the change in the transaction of the store. */
		write(request) {
			if (request.time_zone !== null && !isSupportedTimeZone(request.time_zone))
				return { status: "invalid_time_zone" };
			let result: OwnerPreferencesWriteResult | undefined;
			store.update((current) => {
				if (current.revision !== request.revision) {
					result = { status: "stale", preferences: withKnownTimeZone(current) };
					return null;
				}
				const next: OwnerPreferences = {
					revision: current.revision + 1,
					theme: request.theme,
					language: request.language,
					time_zone: request.time_zone,
				};
				result = { status: "saved", preferences: next };
				return next;
			});
			if (!result) throw new Error("The preferences store ran no change");
			return result;
		},
	};
}
