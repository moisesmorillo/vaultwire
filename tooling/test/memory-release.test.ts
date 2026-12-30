import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Repository root. */
const root = fileURLToPath(new URL("../../", import.meta.url));

/** Text of one repository file. */
function text(path: string): string {
	return readFileSync(join(root, path), "utf8");
}

/** Parsed JSON of one repository file. */
function json(path: string) {
	return JSON.parse(text(path));
}

/** Marketplace file that Claude Code reads. */
const CLAUDE_MARKETPLACE = ".claude-plugin/marketplace.json";
/** Marketplace file that Codex reads. Its entry has an exact version. */
const CODEX_MARKETPLACE = ".agents/plugins/marketplace.json";

/** Value at a JSON path with only fields and indexes, such as `$.plugins[0].version`. */
function valueAt(value: unknown, path: string): unknown {
	return (path.match(/\w+/g) ?? []).reduce<unknown>(
		(item, key) => (item as Record<string, unknown> | undefined)?.[key],
		value,
	);
}

/** Text of one job of a workflow, from its name to the next job. */
function job(workflow: string, name: string): string {
	const jobs = workflow.slice(workflow.indexOf("\njobs:\n"));
	return (
		new RegExp(`\\n  ${name}:\\n(?:(?:    .*)?\\n)*`).exec(`${jobs}\n`)?.[0] ??
		""
	);
}

describe("memory package release", () => {
	it("has its own component, which protocol changes alone do not start", () => {
		const { packages } = json("release-please-config.json");
		expect(packages.packages).toMatchObject({
			component: "vaultwire-memory",
			"release-type": "simple",
			"include-component-in-tag": true,
			"tag-separator": "-",
			"exclude-paths": ["packages/protocol", "packages/ui"],
			"changelog-path": "memory/CHANGELOG.md",
			// Without it, Release Please starts at 1.0.0.
			"initial-version": "0.1.0",
		});
	});

	it("has the same version in the manifest and in each file that a release changes", () => {
		const { packages } = json("release-please-config.json");
		const version = json(".release-please-manifest.json").packages;
		const files = packages.packages["extra-files"] as {
			path: string;
			jsonpath: string;
		}[];
		const versions = files.map(({ path, jsonpath }) => {
			const file = path.startsWith("/") ? path.slice(1) : `packages/${path}`;
			return [file, valueAt(json(file), jsonpath)];
		});
		expect(versions).toEqual([
			["packages/memory/package.json", version],
			[CODEX_MARKETPLACE, version],
		]);
	});

	it("installs the npm package in both hosts, and no local folder", () => {
		const name = /PACKAGE_NAME = "([^"]+)"/.exec(
			text("packages/memory/src/layout.ts"),
		)?.[1];
		expect(json("packages/memory/placeholder/package.json").name).toBe(name);
		const claude = json(CLAUDE_MARKETPLACE);
		const codex = json(CODEX_MARKETPLACE);
		for (const market of [claude, codex]) {
			expect(market.name).toBe("vaultwire");
			expect(market.plugins).toHaveLength(1);
			expect(market.plugins[0]).toMatchObject({
				name: json("packages/memory-codex/.codex-plugin/plugin.json").name,
				source: { source: "npm", package: name },
			});
			expect(JSON.stringify(market)).not.toMatch(/"path"|"\.\//);
		}
		// A version here would hide an update, because the plugin manifest has the version.
		expect(claude.plugins[0].source).not.toHaveProperty("version");
		expect(codex.plugins[0].source.version).toMatch(/^\d+\.\d+\.\d+$/);
	});

	it("starts only from the Release Please workflow", () => {
		const caller = text(".github/workflows/release-please.yml");
		expect(caller).toContain("outputs['packages--release_created']");
		expect(caller).toContain("outputs['packages--tag_name']");
		const release = job(caller, "release-memory");
		expect(release).toContain("memory-created == 'true'");
		expect(release).toContain("uses: ./.github/workflows/release-memory.yml");
		expect(release).not.toContain("secrets");
		const workflow = text(".github/workflows/release-memory.yml");
		expect(
			/\non:\n([\s\S]*?)\npermissions:/
				.exec(workflow)?.[1]
				?.match(/^ {2}\w+/gm),
		).toEqual(["  workflow_call"]);
	});

	it("gives the npm identity only to a job that runs no repository code", () => {
		const workflow = text(".github/workflows/release-memory.yml");
		expect(workflow.match(/id-token: write/g)).toHaveLength(1);
		expect(workflow).not.toMatch(/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
		const build = job(workflow, "build");
		expect(build).toContain("contents: read");
		expect(build).toContain("persist-credentials: false");
		expect(build).toContain("bun run check");
		const publish = job(workflow, "publish");
		expect(publish).toContain("permissions:\n      id-token: write\n    steps");
		expect(publish).not.toMatch(/actions\/checkout|bun |npm (?:install|ci)/);
		for (const [, reference] of workflow.matchAll(/uses: (\S+)/g))
			expect(reference).toMatch(/@[0-9a-f]{40}$/);
	});
});

/** Script of the publish step, without its indentation. */
function publishScript(): string {
	const publish = job(text(".github/workflows/release-memory.yml"), "publish");
	const script = /run: \|\n((?: {10}.*\n|\n)+)/.exec(
		publish.slice(publish.indexOf("name: Publish")),
	)?.[1];
	if (!script) throw new Error("No publish script.");
	return script.replace(/^ {10}/gm, "");
}

/**
 * Run the publish step with a small tarball and fake `curl` and `npm` programs. The registry
 * answers `status` and `body`. Returns the exit code and the arguments of `npm`, if it ran.
 */
function runPublish(
	status: string,
	body: (integrity: string) => string,
	tag = "vaultwire-memory-v1.2.3",
) {
	const folder = mkdtempSync(join(tmpdir(), "vw-publish-"));
	const bin = join(folder, "bin");
	mkdirSync(bin);
	mkdirSync(join(folder, "package"));
	writeFileSync(
		join(folder, "package/package.json"),
		JSON.stringify({ name: "example-memory", version: "1.2.3" }),
	);
	execFileSync("tar", ["-czf", "example-memory-1.2.3.tgz", "package"], {
		cwd: folder,
	});
	const digest = createHash("sha512")
		.update(readFileSync(join(folder, "example-memory-1.2.3.tgz")))
		.digest("base64");
	writeFileSync(join(folder, "body"), body(`sha512-${digest}`));
	for (const [name, script] of [
		[
			"curl",
			`while [ $# -gt 0 ]; do [ "$1" = -o ] && cp "${folder}/body" "$2"; url=$1; shift; done\necho "$url" > "${folder}/url"\nprintf '%s' "${status}"`,
		],
		["npm", `echo "$@" > "${folder}/npm"`],
	] as const) {
		writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const result = spawnSync("bash", ["-c", publishScript()], {
		cwd: folder,
		encoding: "utf8",
		env: {
			PATH: `${bin}:${process.env.PATH}`,
			RELEASE_TAG: tag,
			RUNNER_TEMP: folder,
		},
	});
	const npm = join(folder, "npm");
	return {
		code: result.status,
		url: existsSync(join(folder, "url"))
			? readFileSync(join(folder, "url"), "utf8").trim()
			: null,
		npm: existsSync(npm) ? readFileSync(npm, "utf8").trim() : null,
	};
}

describe("publish step", () => {
	it("publishes a version that npm does not have", () => {
		expect(runPublish("404", () => "{}")).toEqual({
			code: 0,
			url: "https://registry.npmjs.org/example-memory/1.2.3",
			npm: "publish ./example-memory-1.2.3.tgz --access public",
		});
	});

	it("passes without a publish when npm has the same file", () => {
		expect(
			runPublish("200", (integrity) => JSON.stringify({ dist: { integrity } })),
		).toMatchObject({ code: 0, npm: null });
	});

	it.each([
		["another file", "200", '{"dist":{"integrity":"sha512-other"}}'],
		["no integrity", "200", "{}"],
		["a registry error", "503", ""],
	])("fails for %s", (_name, status, body) => {
		const result = runPublish(status, () => body);
		expect(result.code).not.toBe(0);
		expect(result.npm).toBeNull();
	});

	it("fails when the tag names another version", () => {
		const result = runPublish("404", () => "{}", "vaultwire-memory-v1.2.4");
		expect(result.code).not.toBe(0);
		expect(result.npm).toBeNull();
	});
});
