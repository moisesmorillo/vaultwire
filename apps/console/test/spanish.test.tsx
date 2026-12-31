import { PROJECT_A } from "@console/test-fixtures/data";
import { allByRole, byRole, click, mount } from "@console/test-fixtures/mount";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Each screen of the console, with the tabs that it has. */
const SCREENS: readonly (readonly [string, readonly string[]])[] = [
	["/owner", []],
	["/owner/activity?seq=40", []],
	["/owner/activity?seq=37", []],
	["/owner/clients/client-agent/grants", []],
	["/owner/measurements", []],
	["/owner/exports", []],
	["/owner/blob-gc", []],
	[
		"/owner/memory",
		["Importación (3)", "Agentes", "Búsqueda por significado", "Salud"],
	],
	["/owner/memory?tab=import", []],
	[`/owner/memory/records?scope=${PROJECT_A}&record=${"1".repeat(32)}`, []],
	[`/owner/memory/records?scope=${PROJECT_A}`, []],
	[`/owner/memory/import?project=${PROJECT_A}`, []],
	["/owner/profile", []],
	["/owner/not-a-page", []],
];

/**
 * Values that the API sends as English words: states, kinds, roles, phases and reasons. The
 * Spanish console must show a Spanish text for each one. An identifier of the fixtures, such as
 * `client-agent`, is not a value, so a word that touches a hyphen, a dot or a slash is ignored.
 */
const API_WORDS = [
	"marking",
	"deleting",
	"idle",
	"observed",
	"partial",
	"complete",
	"fresh",
	"stale",
	"unknown",
	"active",
	"suspended",
	"withdrawn",
	"revoked",
	"capture",
	"recall",
	"reader",
	"writer",
	"device",
	"app",
	"decision",
	"convention",
	"incident",
	"procedure",
	"project",
	"owner",
	"default",
	"queued",
	"failed",
	"settled",
	"storage_error",
	"not_observed",
	"put",
	"delete",
	"rename",
	"text",
	"blob",
	"binary",
	"owner_console",
	"renamed_only",
];

/** The API words that the visible text of the document has as complete words. */
function englishValues(): string[] {
	const copy = document.body.cloneNode(true) as HTMLElement;
	// A failure code in a code element is an identifier for a search. Its text is beside it.
	for (const code of Array.from(copy.querySelectorAll("code"))) code.remove();
	const text = copy.textContent ?? "";
	return API_WORDS.filter((word) =>
		new RegExp(`(?<![\\w./-])${word}(?![\\w./-])`, "i").test(text),
	);
}

describe("Spanish console", () => {
	it.each(SCREENS)(
		"shows no value of the API as an English word on %s",
		async (path, tabs) => {
			document.documentElement.lang = "es";
			await mount(path);
			expect(englishValues()).toEqual([]);
			for (const tab of tabs) {
				await click(byRole("tab", tab));
				expect(englishValues(), tab).toEqual([]);
			}
		},
	);

	it("uses the word búsqueda for a recall", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/memory");
		for (const tab of allByRole("tab")) {
			await click(tab);
			expect(document.body.textContent).not.toMatch(
				/recuperaci[oó]n|consultas?|\brecall\b/i,
			);
		}
		await click(byRole("tab", "Búsqueda por significado"));
		expect(document.body.textContent).toMatch(/búsquedas? por día/i);
	});
});

describe("document title", () => {
	it.each([
		["/owner", "Overview"],
		["/owner/activity", "Activity"],
		["/owner/clients", "Clients"],
		["/owner/measurements", "Measurements"],
		["/owner/exports", "Backups"],
		["/owner/blob-gc", "Storage"],
		["/owner/memory", "Memory"],
		[`/owner/memory/records?scope=${PROJECT_A}`, "Memories"],
		[`/owner/memory/import?project=${PROJECT_A}`, "Import"],
		["/owner/profile", "Profile"],
		["/owner/not-a-page", "This page does not exist"],
	])("names the screen of %s first", async (path, name) => {
		await mount(path);
		expect(document.title).toBe(`${name} · Vaultwire · Owner console`);
	});

	it("changes with the screen", async () => {
		await mount("/owner");
		await click(byRole("link", "Backups", byRole("navigation")));
		expect(document.title).toBe("Backups · Vaultwire · Owner console");
	});
});
