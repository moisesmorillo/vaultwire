import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isInformationalAttention } from "@plugin/sync/attention";
import { currentLocale, currentPluginText } from "@plugin/ui/locale";
import { createPluginText, TEXTS, TRANSLATED_REASONS } from "@plugin/ui/texts";
import { catalogProblems, LOCALES } from "@vaultwire/ui";
import { describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
	/** Value that the Obsidian mock gives for the application language. */
	language: "en" as unknown,
	/** Makes the language read throw, as a host without the function does. */
	failLanguage: false,
}));

vi.mock("obsidian", () => ({
	/** Reports the test-selected application language. */
	getLanguage: () => {
		if (host.failLanguage) throw new Error("synthetic host failure");
		return host.language;
	},
}));

const sourceDirectory = resolve(import.meta.dirname, "../src");

/** Reads each TypeScript file of one source folder as one text. */
function readSources(folder: string): string {
	const directory = resolve(sourceDirectory, folder);
	return readdirSync(directory)
		.filter((name) => name.endsWith(".ts"))
		.map((name) => readFileSync(resolve(directory, name), "utf8"))
		.join("\n");
}

/** Reads one file of the sync engine. */
function engineSource(name: string): string {
	return readFileSync(resolve(sourceDirectory, "sync", name), "utf8");
}

describe("plugin text catalog", () => {
	it("has each text in each language with the same placeholders", () => {
		expect(catalogProblems(TEXTS)).toEqual([]);
		expect(Object.keys(TEXTS).sort()).toEqual(
			LOCALES.map((locale) => locale.id).sort(),
		);
	});

	it("keeps the three informational reasons equal to the identifiers of the logic", () => {
		const informational = TRANSLATED_REASONS.filter((reason) =>
			isInformationalAttention({ path: "notes/a.md", reason }),
		);
		expect(informational).toEqual([
			"Local binary bytes were preserved as a conflict copy",
			"Local file changed after publication was queued",
			"Local text met newer remote content",
		]);
		expect(informational).toEqual([
			TEXTS.en.reasonBinaryConflictCopy,
			TEXTS.en.reasonChangedAfterQueue,
			TEXTS.en.reasonTextMetRemote,
		]);
	});

	it("shows a byte count in megabytes below one gigabyte and in gigabytes from there", () => {
		const english = createPluginText("en");
		const spanish = createPluginText("es");
		expect(english.size(0)).toBe("less than 0.1 MB");
		expect(english.size(99_999)).toBe("less than 0.1 MB");
		expect(english.size(100_000)).toBe("0.1 MB");
		expect(english.size(87_957_504)).toBe("88 MB");
		expect(english.size(1_234_567)).toBe("1.2 MB");
		expect(english.size(999_940_000)).toBe("999.9 MB");
		// A value that rounds to 1,000 MB shows as one gigabyte, never as "1,000 MB".
		expect(english.size(999_960_000)).toBe("1 GB");
		expect(english.size(1_000_000_000)).toBe("1 GB");
		expect(english.size(2_000_000_000)).toBe("2 GB");
		expect(english.size(7_000_000_000)).toBe("7 GB");
		expect(english.size(9_000_000_000)).toBe("9 GB");
		expect(english.size(2_560_000_000)).toBe("2.6 GB");
		expect(spanish.size(99_999)).toBe("menos de 0,1 MB");
		expect(spanish.size(87_957_504)).toBe("88 MB");
		expect(spanish.size(1_234_567)).toBe("1,2 MB");
		expect(spanish.size(2_560_000_000)).toBe("2,6 GB");
	});

	it("translates only the shown reason and gives an unknown reason back unchanged", () => {
		const english = createPluginText("en");
		const spanish = createPluginText("es");
		for (const reason of TRANSLATED_REASONS) {
			expect(english.reason(reason)).toBe(reason);
			expect(spanish.reason(reason), reason).not.toBe(reason);
		}
		for (const reason of [
			"conflict",
			"HTTP 503",
			"admission_limited",
			"Enrollment create rejected (conflict",
			"",
			"__proto__",
		])
			expect(spanish.reason(reason)).toBe(reason);
	});

	it("names only reasons that the sync engine still produces", () => {
		const engine = readSources("sync");
		expect(TRANSLATED_REASONS.length).toBeGreaterThanOrEqual(35);
		const absent = TRANSLATED_REASONS.filter(
			(reason) => !engine.includes(JSON.stringify(reason)),
		);
		expect(absent).toEqual([]);
	});

	it("has a catalog text for each reason sentence of the sync engine", () => {
		// Sentences of the engine that the owner never reads as a reason. A new sentence must go
		// into the catalog, or into this list with its purpose.
		const notShown = new Set([
			// Start of the enrollment rejection template. The catalog holds the complete template.
			"Enrollment create rejected (",
			// Flag of the journal failure. The panel shows the storageFailure text for it.
			"Device journal storage needs attention",
			// Messages of internal errors that `recordApplyFailure` compares. No reason holds them.
			"Remote create was not confirmed",
			"Binary create was not confirmed",
			"Binary write was not confirmed",
			"Binary read-back did not match remote bytes",
			// Folder name of the settings conflict copies.
			"Vaultwire settings conflicts/",
		]);
		const engine = readSources("sync")
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/^\s*\/\/.*$/gm, "");
		const sentences = new Set<string>();
		for (const match of engine.matchAll(
			/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g,
		)) {
			const text = (match[1] ?? match[2] ?? "").replace(/\s+/g, " ");
			if (!/^[A-Z][a-z-]+ [A-Za-z0-9]/.test(text)) continue;
			// A message of a thrown error is not a reason.
			const before = engine.slice(Math.max(0, match.index - 40), match.index);
			if (/(?:Error|super)\(\s*$/.test(before)) continue;
			sentences.add(text);
		}
		expect(sentences.size).toBeGreaterThanOrEqual(80);
		const translated = new Set(TRANSLATED_REASONS);
		const missing = [...sentences].filter(
			(text) => !translated.has(text) && !notShown.has(text),
		);
		expect(missing).toEqual([]);
		const unused = [...notShown].filter((text) => !sentences.has(text));
		expect(unused).toEqual([]);
	});

	it("translates an enrollment rejection and keeps its code and its path as data", () => {
		const spanish = createPluginText("es");
		const english = createPluginText("en");
		for (const [failure, path] of [
			["conflict", "notas/a.md"],
			["HTTP 503", "notas/con (paréntesis) for x.md"],
			["{path}", "{failure}"],
		]) {
			const reason = `Enrollment create rejected (${failure}) for ${path}`;
			expect(english.reason(reason)).toBe(reason);
			expect(spanish.reason(reason)).toBe(
				`Se rechazó la creación en la inscripción (${failure}) para ${path}`,
			);
		}
		expect(engineSource("reconciliation.ts")).toMatch(
			/`\$\{ENROLLMENT_REJECTION_PREFIX\}\$\{failure\}\) for \$\{path\}`/,
		);
		expect(engineSource("reconciliation.ts")).toContain(
			'const ENROLLMENT_REJECTION_PREFIX = "Enrollment create rejected (";',
		);
	});

	it("names the failure classes in Spanish and keeps a status class as data", () => {
		const spanish = createPluginText("es");
		const english = createPluginText("en");
		expect(
			["4xx", "5xx", "network", "other"].map((name) =>
				english.transportClass(name),
			),
		).toEqual(["4xx", "5xx", "network", "other"]);
		expect(
			["4xx", "5xx", "network", "other"].map((name) =>
				spanish.transportClass(name),
			),
		).toEqual(["4xx", "5xx", "Error de red", "Otro error"]);
	});

	it("uses the corrected Spanish for a text conflict and for the warning", () => {
		const spanish = createPluginText("es");
		expect(spanish.reason("Local text met newer remote content")).toBe(
			"El texto local entró en conflicto con una versión remota más reciente",
		);
		expect(spanish.t("credentialWarning")).toBe(
			"Los tokens se guardan sin cifrar en este dispositivo",
		);
		expect(createPluginText("en").t("credentialWarning")).toBe(
			"Tokens stored unencrypted on this device",
		);
		expect(spanish.t("capacityOf", { used: "1", limit: "10.000" })).toBe(
			"1 de 10.000",
		);
	});

	it("fills placeholders with plain text and groups digits by language", () => {
		const spanish = createPluginText("es");
		expect(spanish.t("noticeConflictCopy", { path: "<b>{path}</b>.md" })).toBe(
			"Vaultwire guardó tu versión como <b>{path}</b>.md",
		);
		expect(createPluginText("en").count(2_000_000_000)).toBe("2,000,000,000");
		expect(spanish.count(2_000_000_000)).toBe("2.000.000.000");
	});
});

describe("relative time", () => {
	/** Epoch milliseconds of one time of the device time zone in November 2026. */
	const local = (day: number, hour: number, minute = 0) =>
		new Date(2026, 10, day, hour, minute).getTime();

	it("counts calendar days of the device, so a day word is true", () => {
		const cases: Array<[at: number, now: number, en: string, es: string]> = [
			// 23 hours, across one midnight: still hours.
			[local(9, 10), local(10, 9), "23 hours ago", "hace 23 horas"],
			// 25 hours, across one midnight.
			[local(9, 23), local(11, 0), "2 days ago", "anteayer"],
			[local(9, 10), local(10, 11), "yesterday", "ayer"],
			// 47 hours: one midnight or two.
			[local(9, 0, 30), local(10, 23, 30), "yesterday", "ayer"],
			[local(9, 10), local(11, 9), "2 days ago", "anteayer"],
			// 71 hours.
			[local(9, 10), local(12, 9), "3 days ago", "hace 3 días"],
			[local(9, 0, 30), local(11, 23, 30), "2 days ago", "anteayer"],
		];
		for (const [at, now, en, es] of cases) {
			const hours = (now - at) / 3_600_000;
			expect(createPluginText("en").relativeTime(at, now), `${hours} h`).toBe(
				en,
			);
			expect(createPluginText("es").relativeTime(at, now), `${hours} h`).toBe(
				es,
			);
		}
	});

	it("shows minutes and hours below one day and never a future time", () => {
		const english = createPluginText("en");
		const at = local(9, 10);
		expect(english.relativeTime(at, at + 59_000)).toBe("now");
		expect(english.relativeTime(at, at + 60_000)).toBe("1 minute ago");
		expect(english.relativeTime(at, at + 59 * 60_000)).toBe("59 minutes ago");
		expect(english.relativeTime(at, at + 60 * 60_000)).toBe("1 hour ago");
		expect(english.relativeTime(at, at - 60_000)).toBe("now");
		expect(createPluginText("es").relativeTime(at, at + 180_000)).toBe(
			"hace 3 minutos",
		);
	});
});

describe("plugin language", () => {
	it("follows the Obsidian language by its primary subtag and falls back to English", () => {
		const cases: Array<[unknown, string]> = [
			["es", "es"],
			["es-ES", "es"],
			["ES", "es"],
			["en", "en"],
			["en-GB", "en"],
			["pt-BR", "en"],
			["zh-TW", "en"],
			["", "en"],
			[undefined, "en"],
			[null, "en"],
			[7, "en"],
		];
		for (const [language, expected] of cases) {
			host.language = language;
			expect(currentLocale(), String(language)).toBe(expected);
		}
		host.language = "es";
		expect(currentPluginText().t("syncNow")).toBe("Sincronizar ahora");
	});

	it("uses English when the host cannot tell its language", () => {
		host.language = "es";
		host.failLanguage = true;
		try {
			expect(currentLocale()).toBe("en");
		} finally {
			host.failLanguage = false;
		}
	});
});

describe("plugin interface source", () => {
	it("writes text only as text nodes and adds no inline handler or style", () => {
		const source = [
			readSources("ui"),
			readFileSync(resolve(sourceDirectory, "settings.ts"), "utf8"),
			readFileSync(resolve(sourceDirectory, "status-panel.ts"), "utf8"),
		].join("\n");
		expect(source).not.toMatch(
			/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\.style\b|setAttribute\(\s*"on/,
		);
	});

	it("registers no command, view, ribbon icon or status bar item", () => {
		const source = [
			readFileSync(resolve(sourceDirectory, "main.ts"), "utf8"),
			readFileSync(resolve(sourceDirectory, "settings.ts"), "utf8"),
		].join("\n");
		expect(source).not.toMatch(
			/addCommand|registerView|addRibbonIcon|addStatusBarItem|new Modal/,
		);
	});
});
