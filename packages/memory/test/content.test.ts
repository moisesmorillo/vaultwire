import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bundledPackages, checkPackage } from "@memory-package/content";
import { PACKAGE_FILES } from "@memory-package/layout";
import { describe, expect, it } from "vitest";

/** Files of a small package that passes every rule. */
const CLEAN = {
	"package.json": JSON.stringify({ name: "example", version: "1.0.0" }),
	"README.md": "See https://github.com/example/example.\n",
	"THIRD_PARTY_NOTICES.md": "## zod\n\nAuthor <author@mail.test>\n",
	"dist/a.js": 'import fs from "node:fs";\nvar x = __require("process");\n',
};

/** Findings of {@link CLEAN} with `changes`. The expected list stays the list of CLEAN. */
async function findingsOf(
	changes: Record<string, string> = {},
	bundled: string[] = [],
): Promise<string[]> {
	const folder = await mkdtemp(join(tmpdir(), "vw-content-"));
	for (const [path, text] of Object.entries({ ...CLEAN, ...changes })) {
		await mkdir(dirname(join(folder, path)), { recursive: true });
		await writeFile(join(folder, path), text);
	}
	return checkPackage(folder, {
		files: Object.keys(CLEAN),
		bundled,
		privateText: ["/build/machine"],
	});
}

/** Join the parts of a planted secret, so this file holds no text of a secret form. */
const planted = (...parts: string[]) => parts.join("");

describe("checkPackage", () => {
	it("checks enrollment before store selection in all three identical import skills", async () => {
		const skills = await Promise.all(
			["claude-code", "codex", "pi"].map((host) =>
				readFile(
					new URL(
						`../../memory-${host}/skills/memory-import/SKILL.md`,
						import.meta.url,
					),
					"utf8",
				),
			),
		);
		expect(new Set(skills).size).toBe(1);
		expect(skills[0]).toContain("another repository");
		expect(skills[0]).toContain("names no repository");
		const first = skills[0]?.split("ask which store")[0];
		expect(first).toContain("npx -y vaultwire-memory status");
		expect(first).toContain("Bound:");
		expect(first).toContain("Do not read the source");
		expect(first).toContain("npx -y vaultwire-memory enroll");
	});
	it.each(["claude", "codex", "pi"])(
		"checks the import skill for %s",
		(host) => {
			expect(PACKAGE_FILES).toContain(`${host}/skills/memory-import/SKILL.md`);
		},
	);
	it("accepts a clean package", async () => {
		expect(await findingsOf()).toEqual([]);
	});

	it.each([
		["a path of the build machine", "at /build/machine/src", "private text"],
		["a macOS home path", planted("/Use", "rs/someone/x"), "home path"],
		["a Linux home path", planted("/ho", "me/someone/x"), "home path"],
		["an npm token", planted("np", "m_", "a".repeat(36)), "token"],
		["a GitHub token", planted("gh", "p_", "a".repeat(36)), "token"],
		[
			"a fine-grained GitHub token",
			planted("github", "_pat_", "a".repeat(30)),
			"token",
		],
		["an Anthropic key", planted("sk", "-ant-", "a".repeat(30)), "token"],
		["an OpenAI key", planted("sk", "-proj-", "a".repeat(30)), "token"],
		[
			"a private key",
			planted("-----BEGIN ", "RSA PRIVATE KEY-----"),
			"private key",
		],
		["an e-mail", planted("someone", "@mail.test"), "e-mail"],
		["an unknown host", "https://vault.someone.dev/mcp", "host"],
		["a vault path", "Agents/Memory/x", "vault path"],
		["a task number", planted("OAB", "-76"), "task number"],
	])("finds %s", async (_name, text, rule) => {
		expect(await findingsOf({ "README.md": text })).toEqual([
			expect.stringContaining(`README.md: ${rule}`),
		]);
	});

	it("finds a file that is not in the list, and a missing file", async () => {
		const folder = await findingsOf({ ".env": "A=1" });
		expect(folder).toEqual([".env: not in the file list"]);
		const empty = await mkdtemp(join(tmpdir(), "vw-content-"));
		await writeFile(join(empty, "package.json"), "{}");
		expect(
			await checkPackage(empty, { files: ["package.json", "a.js"] }),
		).toEqual(["a.js: missing"]);
	});

	it.each([
		['import { z } from "zod";', "zod"],
		['export * from "@vaultwire/protocol";', "@vaultwire/protocol"],
		['await import("./other.js");', "./other.js"],
		['__require("left-pad");', "left-pad"],
		['import "side-effect";', "side-effect"],
	])("finds the import of %s", async (code, name) => {
		expect(await findingsOf({ "dist/a.js": code })).toEqual([
			`dist/a.js: import of ${name}`,
		]);
	});

	it.each([
		["dependencies", { dependencies: { zod: "1.0.0" } }],
		["optionalDependencies", { optionalDependencies: {} }],
		["peerDependencies", { peerDependencies: {} }],
		["bundleDependencies", { bundleDependencies: [] }],
		["scripts", { scripts: { postinstall: "x" } }],
	])("finds %s in package.json", async (field, extra) => {
		expect(await findingsOf({ "package.json": JSON.stringify(extra) })).toEqual(
			[`package.json: field ${field}`],
		);
	});

	it("finds bundled code of a package without a notice", async () => {
		expect(await findingsOf({}, ["zod", "@scope/b"])).toEqual([
			"THIRD_PARTY_NOTICES.md: no notice for @scope/b",
		]);
	});

	it("accepts a require text in a string, which loads nothing", async () => {
		expect(
			await findingsOf({ "dist/a.js": "x.code = 'require(\"ajv/uri\")';" }),
		).toEqual([]);
	});
});

describe("bundledPackages", () => {
	it("names the package of the file and each package inside it", () => {
		expect(
			bundledPackages(
				"../../node_modules/.bun/@scope+b@1.0.0/node_modules/@scope/b/dist/i.js",
				[
					"//#region ../../node_modules/.pnpm/ajv@8.0.0/node_modules/ajv/dist/core.js",
					'const text = "node_modules/no-comment/i.js";',
				].join("\n"),
			),
		).toEqual(["@scope/b", "ajv"]);
	});
});
