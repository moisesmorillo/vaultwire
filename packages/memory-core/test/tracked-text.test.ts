import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "@memory-core/secrets";
import { makeRepository, trackFiles } from "@memory-core/test-fixtures/service";
import { trackedTexts } from "@memory-core/tracked-text";
import { describe, expect, it } from "vitest";

/** Time limit that no Git command of these tests reaches. */
const LIMIT = 10_000;

/** Repository with one tracked test and one file that Git does not track. */
async function checkout(): Promise<string> {
	const { path } = await makeRepository();
	await trackFiles(path, {
		"src/cart.ts": "export const cart = 1;\n",
		"test/cart.test.ts":
			'it("keeps the discount", () => {});\nit("aplica el descuento después", () => {});\n',
		"src/cart.rs": "fn keeps_the_total() {}\n",
		"data/customers.csv": "Maria Lopez of Madrid\n",
	});
	await writeFile(
		join(path, "src/local.ts"),
		"the name of the customer\nkeeps\n",
	);
	return path;
}

describe("trackedTexts", () => {
	it("finds tracked paths and names, and no other text", async () => {
		const found = await trackedTexts(
			await checkout(),
			{
				paths: [
					"src/cart.ts",
					"src/local.ts",
					"src",
					"src/*.ts",
					"-x/a.ts",
					":(bad)a.ts",
				],
				names: [
					"keeps the discount",
					"aplica el descuento después",
					"the name of the customer",
					"keeps the disc",
					"keeps.the discount",
					"--help",
					"keeps_the_total",
					"Maria Lopez of Madrid",
				],
			},
			LIMIT,
		);
		expect([...(found ?? [])].sort()).toEqual([
			"aplica el descuento después",
			"keeps the discount",
			"keeps_the_total",
			"src/cart.ts",
		]);
	});

	it("compares a name as plain text and as whole words", async () => {
		const path = await checkout();
		await trackFiles(path, {
			"test/list.test.ts": 'it("reads [x] from a * list", () => {});\n',
		});
		/** Whether the checkout holds the one name `name`. */
		const holds = async (name: string) =>
			(await trackedTexts(path, { paths: [], names: [name] }, LIMIT))?.has(
				name,
			);
		expect(await holds("reads [x] from a * list")).toBe(true);
		expect(await holds("reads [x] from a * li")).toBe(false);
	});

	it("looks for names in the whole checkout from a subfolder, and for paths below it", async () => {
		const path = await checkout();
		const found = await trackedTexts(
			join(path, "src"),
			{ paths: ["cart.ts"], names: ["keeps the discount"] },
			LIMIT,
		);
		expect(found?.size).toBe(2);
	});

	it("gives an empty set when Git finds nothing", async () => {
		const query = { paths: ["a/b.ts"], names: ["no such name here"] };
		expect(await trackedTexts(await checkout(), query, LIMIT)).toEqual(
			new Set(),
		);
	});

	it("gives null when Git fails or is late", async () => {
		const { path } = await makeRepository(null);
		const query = { paths: ["a.ts"], names: ["a name"] };
		await mkdir(join(path, "x"));
		expect(await trackedTexts(join(path, "gone"), query, LIMIT)).toBeNull();
		for (const failing of ["ls-files", "grep"]) {
			/** Git of which one command passes its time limit. */
			const run: CommandRunner = async (_command, args) => ({
				code: args.includes(failing) ? 124 : 0,
				stdout: "a.ts\0",
				stderr: "",
			});
			expect(await trackedTexts(path, query, LIMIT, run)).toBeNull();
		}
	});

	it("starts no Git process without a text", async () => {
		/** Runner that no test may reach. */
		const run: CommandRunner = async () => {
			throw new Error("Git started.");
		};
		const query = { paths: [], names: [] };
		expect(await trackedTexts("/", query, LIMIT, run)).toEqual(new Set());
	});
});
