/**
 * Content check of the npm package, before it exists as a tarball. npm never forgets a published
 * file, so the build fails when the package holds a file, a text or an import that it must not.
 * @packageDocumentation
 */
import { readdir, readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";

/** File with the license texts of the bundled packages. Authors give their e-mail there. */
const NOTICES = "THIRD_PARTY_NOTICES.md";

/** Hosts that the package can name. Any other host can be the service of a real user. */
const PUBLIC_HOSTS = new Set([
	"127.0.0.1",
	"github.com",
	"json-schema.org",
	"raw.githubusercontent.com",
	"tools.ietf.org",
	"vaultwire.example.com",
	"www.npmjs.com",
	"YOUR-VAULTWIRE-ADDRESS",
]);

/** Text that no file can hold, except {@link NOTICES} and the license. */
const FORBIDDEN: ReadonlyArray<readonly [rule: string, pattern: RegExp]> = [
	["home path", /\/(?:Users|home)\/[\w.-]+/],
	["token", /\b(?:npm_|gh[pousr]_|github_pat_)\w{20,}|\bsk-[\w-]{20,}/],
	["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	["e-mail", /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/],
	["vault path", /\bAgents\/Memory\b/],
	["task number", /\bOAB-\d+/],
];

/** Fields of `package.json` that would install code or run it at the install. */
const FORBIDDEN_FIELDS = [
	"dependencies",
	"optionalDependencies",
	"peerDependencies",
	"bundleDependencies",
	"scripts",
];

/**
 * Module specifiers that the bundle text `source` loads, in any static or literal form. A
 * `require` directly after a quote is not a load: ajv has such texts for code that it writes.
 */
function moduleSpecifiers(source: string): string[] {
	return [
		/(?:^|[\s;])(?:import|export)\b[^"'`]*?from\s*["']([^"']+)["']/gm,
		/(?:^|[\s;])import\s*["']([^"']+)["']/gm,
		/\bimport\(\s*["']([^"']+)["']\s*\)/g,
		/(?<!["'`])\b(?:__)?require\(\s*["']([^"']+)["']\s*\)/g,
	].flatMap((pattern) =>
		[...source.matchAll(pattern)].map((match) => match[1] ?? ""),
	);
}

/**
 * Names of the npm packages that one file in `node_modules` holds: its own package, from `path`,
 * and each package that an earlier build put in it. Such a build leaves the source path in a
 * comment, as in `//#region ../node_modules/ajv/lib/core.ts`.
 */
export function bundledPackages(path: string, source: string): string[] {
	const comments = source.split("\n").filter((line) => /^\s*\/\//.test(line));
	const names = [path, ...comments].flatMap((line) =>
		[...line.matchAll(/node_modules\/((?:@[\w.-]+\/)?[\w-][\w.-]*)\//g)]
			.map((match) => match[1] ?? "")
			.slice(-1),
	);
	return [...new Set(names)].sort();
}

/** Findings of one text file against the text rules. */
function textFindings(text: string, privateText: readonly string[]): string[] {
	const found = FORBIDDEN.flatMap(([rule, pattern]) => {
		const match = pattern.exec(text);
		return match ? [`${rule} at offset ${match.index}`] : [];
	});
	if (privateText.some((value) => text.includes(value)))
		found.push("private text of the build machine");
	const hosts = [...text.matchAll(/https?:\/\/([\w-]+(?:\.[\w-]+)*)/g)].map(
		(match) => match[1] ?? "",
	);
	const unknown = hosts.find((host) => !PUBLIC_HOSTS.has(host));
	if (unknown) found.push(`host ${unknown}`);
	return found;
}

/**
 * Check the package folder. Returns one line per finding, and an empty list for a package that can
 * be published. A finding never repeats a forbidden text, because the output goes to a public log.
 * @param folder - Folder with the exact files of the package.
 * @param options - The exact file list, the npm packages whose code the bundles hold, and text of
 *   the build machine that no file can hold, such as the home folder and the checkout path.
 */
export async function checkPackage(
	folder: string,
	options: {
		files: readonly string[];
		bundled?: readonly string[];
		privateText?: readonly string[];
	},
): Promise<string[]> {
	const present = (
		await readdir(folder, { recursive: true, withFileTypes: true })
	)
		.filter((entry) => !entry.isDirectory())
		.map((entry) => relative(folder, join(entry.parentPath, entry.name)))
		.sort();
	const findings = [
		...present
			.filter((path) => !options.files.includes(path))
			.map((path) => `${path}: not in the file list`),
		...options.files
			.filter((path) => !present.includes(path))
			.map((path) => `${path}: missing`),
	];
	let notices = "";
	for (const path of present) {
		const text = await readFile(join(folder, path), "utf8");
		if (path === NOTICES) {
			notices = text;
			continue;
		}
		if (path !== "LICENSE")
			findings.push(
				...textFindings(text, options.privateText ?? []).map(
					(finding) => `${path}: ${finding}`,
				),
			);
		if (path.endsWith(".js")) {
			for (const name of new Set(moduleSpecifiers(text)))
				if (!name.startsWith("node:") && !builtinModules.includes(name))
					findings.push(`${path}: import of ${name}`);
		}
		if (path === "package.json") {
			const manifest = JSON.parse(text) as Record<string, unknown>;
			for (const field of FORBIDDEN_FIELDS)
				if (field in manifest) findings.push(`${path}: field ${field}`);
		}
	}
	for (const name of options.bundled ?? [])
		if (!notices.split("\n").includes(`## ${name}`))
			findings.push(`${NOTICES}: no notice for ${name}`);
	return findings;
}
