import { catalogProblems, LOCALES, type LocaleId } from "@vaultwire/ui";
import worker from "@worker/index";
import { decodeEntities, visibleTexts } from "@worker/test-fixtures/html-forms";
import {
	renderConsentPage,
	renderMemoryConsentPage,
	renderOwnerConsentPage,
} from "@worker/transport/pages/consent";
import {
	KNOWN_MESSAGES,
	renderMessagePage,
} from "@worker/transport/pages/message";
import { PAGE_TEXTS, pageText } from "@worker/transport/pages/texts";
import { describe, expect, it } from "vitest";

/** Synthetic server data of the rendered pages. A test accepts these values as they are. */
const DATA = {
	clientName: "Synthetic client",
	clientId: "client-0001",
	host: "service.test",
	redirectUri: "https://client.test/callback",
	requestedOn: "2026-11-07 21:30 UTC",
	handle: "consent-handle",
	remoteDisplay: "github.com/org/repo",
	remote: "https://github.com/org/repo",
	projectId: "project-0001",
	displayPath: "org/repo",
};

/** Texts that are not of a language: proper names, identifiers and server data. */
const NOT_TRANSLATED = new Set([
	"Vaultwire",
	"vault:read",
	"vault:write",
	"vault:delete",
	"owner:memory",
	"memory:recall memory:capture",
	...Object.values(DATA),
]);

/** Pattern that one catalog text matches, with each placeholder as free text. */
function patternOf(text: string): RegExp {
	return new RegExp(
		`^${text
			.split(/\{[a-zA-Z][a-zA-Z0-9]*\}/)
			.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
			.join("[\\s\\S]+")}$`,
	);
}

/** Each page of this surface, rendered in `locale` with the synthetic data. */
async function pagesIn(locale: LocaleId): Promise<Record<string, string>> {
	const frame = {
		locale,
		theme: null,
		clientName: DATA.clientName,
		clientId: DATA.clientId,
		host: DATA.host,
		redirectUri: DATA.redirectUri,
		requestedOn: DATA.requestedOn,
	};
	const memory = {
		...frame,
		role: "adapter" as const,
		scopes: ["memory:recall", "memory:capture"],
		remoteDisplay: DATA.remoteDisplay,
		remote: DATA.remote,
		aliasProject: null,
		projects: [{ projectId: DATA.projectId, displayPath: DATA.displayPath }],
		handle: DATA.handle,
		refusal: null,
	};
	const open = await worker.fetch(
		new Request("https://worker.invalid/open", {
			headers: { cookie: `vw-locale=${locale}` },
		}),
	);
	return {
		vault: renderConsentPage({
			...frame,
			scopes: ["vault:read", "vault:write", "vault:delete"],
			handle: DATA.handle,
		}),
		memoryChoice: memory.handle ? renderMemoryConsentPage(memory) : "",
		memoryAlias: renderMemoryConsentPage({
			...memory,
			aliasProject: {
				projectId: DATA.projectId,
				displayPath: DATA.displayPath,
			},
		}),
		memoryRecall: renderMemoryConsentPage({ ...memory, role: "recall" }),
		memoryImporter: renderMemoryConsentPage({
			...memory,
			role: "importer",
			remote: null,
			remoteDisplay: null,
		}),
		refusalCount: renderMemoryConsentPage({
			...memory,
			handle: null,
			remote: null,
			remoteDisplay: null,
			refusal: "remote_count",
		}),
		refusalUnsupported: renderMemoryConsentPage({
			...memory,
			handle: null,
			remote: null,
			remoteDisplay: null,
			refusal: "remote_unsupported",
		}),
		refusalGeneric: renderMemoryConsentPage({
			...memory,
			handle: null,
			remote: null,
			remoteDisplay: null,
		}),
		owner: renderOwnerConsentPage({
			...frame,
			handle: DATA.handle,
			minutes: 15,
		}),
		open: await open.text(),
		...Object.fromEntries(
			[
				...Object.keys(KNOWN_MESSAGES),
				"Memory binding refused: alias_conflict",
			].map((text) => [
				`message ${text}`,
				renderMessagePage({ locale, theme: null, status: 400, text }),
			]),
		),
	};
}

describe("page text catalog", () => {
	it("has each key in each language, with the same placeholders", () => {
		expect(catalogProblems(PAGE_TEXTS)).toEqual([]);
	});

	it("keeps the English text of each known error equal to its plain body", () => {
		for (const [wire, known] of Object.entries(KNOWN_MESSAGES))
			expect(PAGE_TEXTS.en[known.message], wire).toBe(wire);
		expect(PAGE_TEXTS.en.msgBindingRefused).toBe(
			"Memory binding refused: {reason}",
		);
	});

	it("uses one Spanish word for the scopes and the reviewed terms", () => {
		const spanish = Object.values(PAGE_TEXTS.es).join("\n");
		expect(spanish).not.toMatch(/alcance/i);
		expect(spanish).not.toContain("interruptores de corte");
		expect(spanish).toContain("interruptores de emergencia");
		expect(PAGE_TEXTS.es.factScopes).toBe("Permisos");
		expect(PAGE_TEXTS.es.scopeWriteText).toBe(
			"Crear y editar notas. Este permiso por sí solo no permite eliminar notas.",
		);
	});

	it("gives a translated text to each key in Spanish", () => {
		// A key with the same text in both languages is a proper name or a format.
		const same = Object.keys(PAGE_TEXTS.en).filter(
			(key) =>
				PAGE_TEXTS.en[key as keyof typeof PAGE_TEXTS.en] ===
				PAGE_TEXTS.es[key as keyof typeof PAGE_TEXTS.es],
		);
		expect(same).toEqual(["messageTitle"]);
	});

	it("escapes a value and never reads a placeholder inside a value", () => {
		expect(
			pageText("en", "consentHeading", { client: "<b>{client}</b>" }),
		).toBe("Authorize &lt;b&gt;{client}&lt;/b&gt;?");
	});

	it.each(LOCALES.map((locale) => locale.id))(
		"shows no text outside the catalog on each page in %s",
		async (locale) => {
			const patterns = Object.values(PAGE_TEXTS[locale]).map(patternOf);
			for (const [name, html] of Object.entries(await pagesIn(locale))) {
				expect(html, name).toContain(`<html lang="${locale}">`);
				const texts = visibleTexts(html);
				expect(texts.length, name).toBeGreaterThan(3);
				for (const text of texts) {
					const known =
						NOT_TRANSLATED.has(text) ||
						patterns.some((pattern) => pattern.test(text));
					expect(known, `${name}: ${text}`).toBe(true);
				}
			}
		},
	);

	it("shows no English catalog text on a Spanish page", async () => {
		const english = new Set(
			Object.entries(PAGE_TEXTS.en)
				.filter(([key]) => key !== "messageTitle")
				.map(([, text]) => text)
				.filter((text) => !text.includes("{")),
		);
		for (const [name, html] of Object.entries(await pagesIn("es")))
			for (const text of visibleTexts(html))
				expect(english.has(decodeEntities(text)), `${name}: ${text}`).toBe(
					false,
				);
	});
});
