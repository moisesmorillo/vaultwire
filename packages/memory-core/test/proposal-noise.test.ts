import {
	aboutOneRequest,
	asksToRemember,
	onlyAsksForWork,
	recalledNameIn,
} from "@memory-core/proposal-noise";
import { hasChanges } from "@memory-core/repository";
import { DOMAIN_RULES } from "@memory-core/test-fixtures/domain-rules";
import { describe, expect, it } from "vitest";

describe("aboutOneRequest", () => {
	it.each([
		"The user asked to run the command without changes.",
		"The user asked not to change files.",
		"Keep troubleshooting to the command line in this task.",
		"When diagnosing scripts/labels.ts for the current request",
		"Read-only troubleshooting of scripts/labels.ts",
		"Diagnose the script without editing any files.",
		"When diagnosing under a no-file-change constraint",
		"El usuario pidió ejecutar el comando y explicar el fallo.",
		"La usuaria solicitó un diagnóstico.",
		"Esta solicitud fue solo de diagnóstico.",
		"El usuario solicitó ejecutar el script sin cambiar archivos.",
		"El alcance de ESTA EJECUCIÓN se limita al diagnóstico.",
	])("finds %s", (text) => {
		expect(aboutOneRequest(text)).toBe(true);
	});

	it.each([
		"Represent every amount as an integer number of cents.",
		"When the user asks for a release, run bun run release:dry first.",
		"Do not run this task in parallel with the import.",
		"When a session expires, the API returns 401 and not 403.",
		"The user table has no primary key on staging.",
		"Retry the request two times, because the partner drops the first one.",
		"Cuando el usuario pide un reembolso, crear una nota de crédito.",
		"Las tareas nocturnas no pueden correr en paralelo.",
		"Never edit files under generated/ by hand.",
		"Nunca cambiar archivos de la carpeta generated a mano.",
		...DOMAIN_RULES,
	])("leaves %s", (text) => {
		expect(aboutOneRequest(text)).toBe(false);
	});
});

describe("onlyAsksForWork", () => {
	/** One user statement with `observation`. */
	const said = (observation: string) =>
		({ type: "user_statement", observation }) as const;

	it.each([
		["The user asked to run the script and explain the failure."],
		["The user reported a failure and requested a diagnosis only."],
		[
			"El usuario pidió un diagnóstico.",
			"El usuario solicitó explicar el comando.",
		],
		["Run the script and tell me why it fails. Do not change any file."],
		["Corre el script y dime por qué falla. No cambies archivos."],
		["The user asked why the script is now broken."],
	])("is true for a request: %s", (...observations) => {
		expect(onlyAsksForWork(observations.map(said))).toBe(true);
	});

	it("is false for a stated rule, also when the user asked for it", () => {
		for (const text of [
			"The user said the team decided to use integer cents.",
			"The user asked to always use integer cents.",
			"The user asked for empty output on every failure.",
			"El usuario pidió la zona UTC en todos los informes.",
			"The owner asked that generated files are never edited.",
			"El usuario pidió que desde ahora se use la zona UTC.",
			"El partner cambió el límite de cuota.",
			"When a refund is requested, the API answers 202.",
			"La solicitud de reembolso responde 202.",
			"The user asked to use integer cents for amounts.",
			"The owner asked that refunds go through the queue.",
			"The user asked to avoid default exports.",
			"El usuario pidió usar la zona UTC en la API.",
			"The user asked why it fails and said the limit is now 3600.",
			"El usuario pidió un diagnóstico y dijo que el límite ahora es de 3600.",
			"El usuario pidió que los reembolsos pasen por la cola.",
			...DOMAIN_RULES,
		])
			expect(onlyAsksForWork([said(text)]), text).toBe(false);
	});

	it("is false when one item is a test or a commit", () => {
		expect(
			onlyAsksForWork([
				said("The user asked why the test fails."),
				{
					type: "commit",
					sha: "a".repeat(40),
					observation: "The user asked why it fails.",
				},
			]),
		).toBe(false);
	});
});

describe("asksToRemember", () => {
	/** Whether one user statement with `observation` asks to remember. */
	const asks = (observation: string) =>
		asksToRemember([{ type: "user_statement", observation }]);

	it("finds an explicit request to keep a fact", () => {
		for (const text of [
			"The user asked to remember that staging has no cron.",
			"Remember this: staging has no cron.",
			"The user asked to save this in project memory.",
			"El usuario pidió recordar que staging no tiene cron.",
			"Recuerda que staging no tiene cron.",
			"Guarda esto en la memoria del proyecto.",
		])
			expect(asks(text), text).toBe(true);
	});

	it("leaves other work and other evidence", () => {
		for (const text of [
			"The user asked to save the file.",
			"The process runs out of memory.",
			"El usuario pidió guardar el archivo.",
		])
			expect(asks(text), text).toBe(false);
		expect(
			asksToRemember([
				{ type: "commit", sha: "a".repeat(40), observation: "Remember this." },
			]),
		).toBe(false);
	});
});

describe("recalledNameIn", () => {
	const recalled = [
		{
			memory_id: "m1",
			condition: "When scripts/labels.ts stops with LabelTrayError",
			conclusion: "Run it with LABEL_TRAY=north-2. ENOENT is another case.",
		},
	];

	it("finds a specific name that a recalled memory holds", () => {
		for (const text of [
			"LabelTrayError needs a value.",
			"A command-scoped LABEL_TRAY assignment worked.",
		])
			expect(recalledNameIn(text, recalled), text).toBe("m1");
	});

	it("does not count a path, a common code or a part of a name", () => {
		for (const text of [
			"scripts/labels.ts prints on the second tray.",
			"ENOENT means that the CSV is absent.",
			"LABEL_TRAY_SIZE is in millimetres.",
			"Labels go to the north tray.",
		])
			expect(recalledNameIn(text, recalled), text).toBeUndefined();
	});
});

describe("hasChanges", () => {
	it("counts a failure of Git as a change, so no refusal stands on it", async () => {
		/** Git with exit code `code` and no output. */
		const git = (code: number) => async () => ({
			code,
			stdout: "",
			stderr: "",
		});
		expect(await hasChanges("/repo", git(128))).toBe(true);
		expect(await hasChanges("/repo", git(0))).toBe(false);
	});
});
