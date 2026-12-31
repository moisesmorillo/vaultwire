import { OwnerApiErrorSchema } from "@protocol/schemas/owner-api";
import {
	DEFAULT_OWNER_PREFERENCES,
	OWNER_LANGUAGES,
	OWNER_PREFERENCES_TIME_ZONE_MAX,
	OWNER_THEME_IDS,
	OwnerPreferencesChangeRequestSchema,
	OwnerPreferencesSchema,
	OwnerPreferencesWriteRequestSchema,
	OwnerPreferencesWriteResultSchema,
	StoredOwnerPreferencesSchema,
} from "@protocol/schemas/owner-preferences";
import { describe, expect, it } from "vitest";

/** Synthetic saved preferences at revision 3. */
const SAVED = {
	revision: 3,
	theme: "rose-pine",
	language: "es",
	time_zone: "Europe/Madrid",
} as const;

describe("owner preferences contracts", () => {
	it("fixes the themes, the languages and the defaults of a vault without a saved value", () => {
		expect(OWNER_THEME_IDS).toEqual([
			"nox",
			"nova",
			"argus",
			"alba",
			"rose-pine",
			"rose-pine-dawn",
		]);
		expect(OWNER_LANGUAGES).toEqual(["auto", "en", "es"]);
		expect(OWNER_PREFERENCES_TIME_ZONE_MAX).toBe(64);
		expect(DEFAULT_OWNER_PREFERENCES).toEqual({
			revision: 0,
			theme: null,
			language: "auto",
			time_zone: null,
		});
		expect(OwnerPreferencesSchema.parse(DEFAULT_OWNER_PREFERENCES)).toEqual(
			DEFAULT_OWNER_PREFERENCES,
		);
	});

	it("accepts each theme, each language and a time zone name or null", () => {
		for (const theme of [...OWNER_THEME_IDS, null])
			for (const language of OWNER_LANGUAGES)
				for (const time_zone of ["UTC", "America/Argentina/Buenos_Aires", null])
					expect(
						OwnerPreferencesChangeRequestSchema.safeParse({
							revision: 0,
							theme,
							language,
							time_zone,
						}).success,
					).toBe(true);
	});

	it("refuses an unknown value, an absent member and an extra member", () => {
		const valid = { ...SAVED };
		for (const body of [
			{ ...valid, theme: "solarized" },
			{ ...valid, theme: "" },
			{ ...valid, language: "fr" },
			{ ...valid, language: null },
			{ ...valid, time_zone: "" },
			{ ...valid, time_zone: "x".repeat(65) },
			{ ...valid, time_zone: "Europe/Madrid; Path=/" },
			{ ...valid, time_zone: " Europe/Madrid" },
			{ ...valid, time_zone: 1 },
			{ ...valid, revision: -1 },
			{ ...valid, revision: 1.5 },
			{ ...valid, revision: "3" },
			{ ...valid, revision: Number.MAX_SAFE_INTEGER + 1 },
			{ ...valid, density: "compact" },
			{ revision: 3, theme: "nox", language: "en" },
			{ revision: 3, theme: "nox", time_zone: null },
			{ revision: 3, language: "en", time_zone: null },
			{ theme: "nox", language: "en", time_zone: null },
			{},
		])
			expect(
				OwnerPreferencesChangeRequestSchema.safeParse(body).success,
				JSON.stringify(body),
			).toBe(false);
		expect(OwnerPreferencesSchema.safeParse({ ...valid, x: 1 }).success).toBe(
			false,
		);
	});

	it("accepts a time zone name of 64 characters", () => {
		const name = `A/${"b".repeat(62)}`;
		expect(name).toHaveLength(64);
		expect(
			OwnerPreferencesChangeRequestSchema.safeParse({
				...SAVED,
				time_zone: name,
			}).success,
		).toBe(true);
	});

	it("binds a Vault write to one owner subject", () => {
		expect(
			OwnerPreferencesWriteRequestSchema.parse({
				owner_subject: "synthetic-owner",
				...SAVED,
			}),
		).toEqual({ owner_subject: "synthetic-owner", ...SAVED });
		expect(OwnerPreferencesWriteRequestSchema.safeParse(SAVED).success).toBe(
			false,
		);
	});

	it("gives the current value with a saved and with a stale result", () => {
		for (const status of ["saved", "stale"])
			expect(
				OwnerPreferencesWriteResultSchema.safeParse({
					status,
					preferences: SAVED,
				}).success,
			).toBe(true);
		expect(
			OwnerPreferencesWriteResultSchema.safeParse({
				status: "invalid_time_zone",
			}).success,
		).toBe(true);
		expect(
			OwnerPreferencesWriteResultSchema.safeParse({ status: "stale" }).success,
		).toBe(false);
	});

	it("reads a stored value with one bad member as the default of that member", () => {
		const values = {
			theme: SAVED.theme,
			language: SAVED.language,
			time_zone: SAVED.time_zone,
		};
		expect(StoredOwnerPreferencesSchema.parse(values)).toEqual(values);
		expect(
			StoredOwnerPreferencesSchema.parse({
				theme: "retired-theme",
				language: "fr",
				time_zone: 7,
				other: true,
			}),
		).toEqual({ theme: null, language: "auto", time_zone: null });
		expect(
			StoredOwnerPreferencesSchema.parse({ ...values, theme: "gone" }),
		).toEqual({ ...values, theme: null });
		expect(StoredOwnerPreferencesSchema.parse({})).toEqual({
			theme: null,
			language: "auto",
			time_zone: null,
		});
	});

	it("holds no revision in the stored value, and refuses a value that is not an object", () => {
		expect(StoredOwnerPreferencesSchema.parse(SAVED)).not.toHaveProperty(
			"revision",
		);
		for (const stored of [null, [], "text", 3])
			expect(StoredOwnerPreferencesSchema.safeParse(stored).success).toBe(
				false,
			);
	});

	it("lets an error body carry the current preferences", () => {
		const body = {
			code: "stale_revision",
			message: "The preferences changed. Review them and try again.",
			preferences: SAVED,
		};
		expect(OwnerApiErrorSchema.parse(body)).toEqual(body);
		expect(
			OwnerApiErrorSchema.safeParse({
				...body,
				preferences: { ...SAVED, theme: "solarized" },
			}).success,
		).toBe(false);
	});
});
