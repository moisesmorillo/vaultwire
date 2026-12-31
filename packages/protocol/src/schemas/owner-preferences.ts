/**
 * Contracts of the owner preferences that the service stores and each device of the owner
 * shares: theme, language and time zone. The view options of one device (density, sidebar form,
 * ring size) stay in the browser and are not part of these contracts.
 *
 * The preferences carry a `revision`. A change names the revision that the owner read, and the
 * Vault applies it only while the stored revision is the same.
 * @packageDocumentation
 */
import { OwnerSubjectSchema } from "@protocol/schemas/auth";
import * as z from "zod";

/**
 * Identifiers of the themes that `@vaultwire/ui` ships, in the order of its appearance menu.
 * This package does not depend on the design system, so a Worker test compares the two lists.
 */
export const OWNER_THEME_IDS = [
	"nox",
	"nova",
	"argus",
	"alba",
	"rose-pine",
	"rose-pine-dawn",
] as const;

/**
 * Language values of the preferences. `auto` selects the language of the browser. Each other
 * value is the identifier of a language that `@vaultwire/ui` registers.
 */
export const OWNER_LANGUAGES = ["auto", "en", "es"] as const;

/** Largest length of a time zone name, in UTF-16 code units. */
export const OWNER_PREFERENCES_TIME_ZONE_MAX = 64;

/** Identifier of one registered theme. */
export const OwnerThemeIdSchema = z.enum(OWNER_THEME_IDS);

/** Language of the interface, or `auto` for the language of the browser. */
export const OwnerLanguageSchema = z.enum(OWNER_LANGUAGES);

/**
 * Form of an IANA time zone name: segments of ASCII letters, digits, `_`, `+` and `-` with `/`
 * between them, at most {@link OWNER_PREFERENCES_TIME_ZONE_MAX} characters. The form holds no
 * space and no cookie or header separator. This schema does not tell if the runtime knows the
 * name: the Worker checks that before it stores one.
 */
export const OwnerTimeZoneSchema = z
	.string()
	.min(1)
	.max(OWNER_PREFERENCES_TIME_ZONE_MAX)
	.regex(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/);

/**
 * Revision of the preferences: 0 while the owner never saved them, and 1 more after each saved
 * change.
 */
export const OwnerPreferencesRevisionSchema = z
	.number()
	.int()
	.nonnegative()
	.safe();

/**
 * The three shared values, each one required. `theme` `null` follows the color scheme of the
 * system. `time_zone` `null` selects the time zone of the device.
 */
const OwnerPreferenceValues = {
	theme: OwnerThemeIdSchema.nullable(),
	language: OwnerLanguageSchema,
	time_zone: OwnerTimeZoneSchema.nullable(),
} as const;

/** Body of `GET /preferences` and of a saved change: the stored values and their revision. */
export const OwnerPreferencesSchema = z
	.object({
		revision: OwnerPreferencesRevisionSchema,
		...OwnerPreferenceValues,
	})
	.strict();

/**
 * Body of `POST /preferences`. `revision` is the revision that the owner read. Each value is
 * required, so an absent member is a refused request and never removes a stored value.
 */
export const OwnerPreferencesChangeRequestSchema = z
	.object({
		revision: OwnerPreferencesRevisionSchema,
		...OwnerPreferenceValues,
	})
	.strict();

/** The preferences of a vault whose owner never saved them. */
export const DEFAULT_OWNER_PREFERENCES = {
	revision: 0,
	theme: null,
	language: "auto",
	time_zone: null,
} as const satisfies z.infer<typeof OwnerPreferencesSchema>;

/**
 * Decoder of the stored JSON value: the three values without the revision. The Vault keeps the
 * revision in its own counter, so a value that does not decode never moves the revision back. A
 * value that is not an object is refused, and the reader then uses the three defaults. A member
 * that this release does not accept, for example a retired theme, reads as its default, so one
 * bad member does not hide the others. Unknown members are dropped.
 */
export const StoredOwnerPreferencesSchema = z.object({
	theme: OwnerPreferenceValues.theme.catch(DEFAULT_OWNER_PREFERENCES.theme),
	language: OwnerPreferenceValues.language.catch(
		DEFAULT_OWNER_PREFERENCES.language,
	),
	time_zone: OwnerPreferenceValues.time_zone.catch(
		DEFAULT_OWNER_PREFERENCES.time_zone,
	),
});

/** Vault request of the preferences read. The Vault checks the subject before the read. */
export const OwnerPreferencesReadRequestSchema = z
	.object({ owner_subject: OwnerSubjectSchema })
	.strict();

/** Vault request of one change: the verified subject and the body of the change. */
export const OwnerPreferencesWriteRequestSchema = z
	.object({
		owner_subject: OwnerSubjectSchema,
		revision: OwnerPreferencesRevisionSchema,
		...OwnerPreferenceValues,
	})
	.strict();

/**
 * Result of one change in the Vault.
 * - `saved`: the change ran. `preferences` holds the new revision.
 * - `stale`: the stored revision is not the observed one. Nothing changed, and `preferences` is
 *   the current value.
 * - `invalid_time_zone`: the runtime does not know the time zone name. Nothing changed.
 */
export const OwnerPreferencesWriteResultSchema = z.discriminatedUnion(
	"status",
	[
		z
			.object({
				status: z.enum(["saved", "stale"]),
				preferences: OwnerPreferencesSchema,
			})
			.strict(),
		z.object({ status: z.literal("invalid_time_zone") }).strict(),
	],
);

/** Identifier of one registered theme. */
export type OwnerThemeId = z.infer<typeof OwnerThemeIdSchema>;
/** Language of the interface, or `auto`. */
export type OwnerLanguage = z.infer<typeof OwnerLanguageSchema>;
/** Stored preferences with their revision. */
export type OwnerPreferences = z.infer<typeof OwnerPreferencesSchema>;
/** One change of the preferences at an observed revision. */
export type OwnerPreferencesChangeRequest = z.infer<
	typeof OwnerPreferencesChangeRequestSchema
>;
/** Vault request of the preferences read. */
export type OwnerPreferencesReadRequest = z.infer<
	typeof OwnerPreferencesReadRequestSchema
>;
/** Vault request of one preferences change. */
export type OwnerPreferencesWriteRequest = z.infer<
	typeof OwnerPreferencesWriteRequestSchema
>;
/** Result of one preferences change in the Vault. */
export type OwnerPreferencesWriteResult = z.infer<
	typeof OwnerPreferencesWriteResultSchema
>;
