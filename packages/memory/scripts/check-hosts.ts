/**
 * Manual check before a release: install, update and remove the npm package with the real Claude
 * Code, Codex and Pi programs. Run it with `bun run --filter '@vaultwire/memory' check:hosts`.
 * CI does not run it, because CI has no host program.
 *
 * It builds two versions, serves them from an npm registry on loopback, and makes a marketplace
 * repository in a temporary folder. The hosts run the commands of the package README. The
 * temporary Git configuration replaces the GitHub repository with the marketplace repository. Each host gets a temporary home and configuration folder and
 * no variable of the user except `PATH`. It needs no login, runs no model and publishes nothing.
 * The temporary folder goes away at the end, also after a failure.
 * @packageDocumentation
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assemblePackage } from "@memory-package/assemble";
import { PACKAGE_NAME } from "@memory-package/layout";

/** The two versions. They exist only in the temporary registry. */
const VERSIONS = ["0.0.1", "0.0.2"] as const;
/** Name of the plugin and of the marketplace, as the README commands use them. */
const PLUGIN = "vaultwire-memory@vaultwire";
/** Repository in the README commands. Git gets {@link market} in its place. */
const REPOSITORY_NAME = "moisesmorillo/vaultwire";
/** Longest time of one host command, in milliseconds. */
const COMMAND_TIMEOUT_MS = 120_000;
/** The two tools that each host must get. */
const TOOLS = ["memory_propose", "memory_recall"];

/** Temporary folder of the complete run. */
const root = await realpath(await mkdtemp(join(tmpdir(), "vw-check-hosts-")));
/** Working directory of the hosts. */
const work = join(root, "work");
/** Marketplace repository. */
const market = join(root, "market");
/** Environment of each host program. */
const environment: NodeJS.ProcessEnv = {
	PATH: process.env.PATH,
	HOME: join(root, "home"),
	TMPDIR: join(root, "tmp"),
	TERM: "dumb",
	CLAUDE_CONFIG_DIR: join(root, "home/.claude"),
	CODEX_HOME: join(root, "home/.codex"),
	PI_CODING_AGENT_DIR: join(root, "home/.pi/agent"),
	NPM_CONFIG_USERCONFIG: join(root, "home/.npmrc"),
	NPM_CONFIG_CACHE: join(root, "npm-cache"),
	VAULTWIRE_MEMORY_HOME: join(root, "memory"),
	VAULTWIRE_MEMORY_SECRET_STORE: "file",
	DISABLE_AUTOUPDATER: "1",
};

/** Run one program in {@link work}. Returns its output. Throws with the output on a failure. */
function run(program: string, args: string[], cwd = work): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			program,
			args,
			{ cwd, env: environment, timeout: COMMAND_TIMEOUT_MS },
			(error, stdout, stderr) => {
				const text = `${stdout}${stderr}`;
				if (error) reject(new Error(`${program} ${args.join(" ")}\n${text}`));
				else resolve(text);
			},
		);
		child.stdin?.end();
	});
}

/**
 * Start `program`, send each message as one JSON line, and read JSON lines until `done` returns a
 * value. Then the program stops. Throws when it ends first or after {@link COMMAND_TIMEOUT_MS}.
 */
function ask<T>(
	program: string,
	args: string[],
	messages: object[],
	done: (line: Record<string, unknown>) => T | undefined,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const child = spawn(program, args, {
			cwd: work,
			env: environment,
			stdio: ["pipe", "pipe", "ignore"],
		});
		const timer = setTimeout(() => child.kill(), COMMAND_TIMEOUT_MS);
		let text = "";
		child.once("error", reject);
		child.once("close", () => {
			clearTimeout(timer);
			reject(new Error(`${program} gave no answer.`));
		});
		child.stdout.on("data", (part) => {
			text += part;
			const lines = text.split("\n");
			text = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.startsWith("{")) continue;
				const value = done(JSON.parse(line));
				if (value === undefined) continue;
				resolve(value);
				child.kill();
			}
		});
		for (const message of messages)
			child.stdin.write(`${JSON.stringify(message)}\n`);
	});
}

/** Ask the Codex app server for one method result. */
function askCodex(method: string, params: object): Promise<unknown> {
	return ask(
		"codex",
		["app-server"],
		[
			{
				id: 1,
				method: "initialize",
				params: { clientInfo: { name: "check", version: "0" } },
			},
			{ method: "initialized" },
			{ id: 2, method, params },
		],
		(line) =>
			line.id === 2 ? (line.result ?? { error: line.error }) : undefined,
	);
}

/** Throw when `text` does not hold each of `parts`. */
function need(text: string, ...parts: string[]): void {
	for (const part of parts)
		if (!text.includes(part)) throw new Error(`No "${part}" in:\n${text}`);
}

/** Versions that the registry shows. The second one appears before the update steps. */
let published: readonly string[] = VERSIONS.slice(0, 1);

/** Write both marketplace files for `version` and commit them. */
async function writeMarketplace(version: string): Promise<void> {
	const source = { source: "npm", package: PACKAGE_NAME };
	for (const [path, value] of [
		[
			".claude-plugin/marketplace.json",
			{
				name: "vaultwire",
				owner: { name: "Vaultwire" },
				plugins: [{ name: "vaultwire-memory", source }],
			},
		],
		[
			".agents/plugins/marketplace.json",
			{
				name: "vaultwire",
				interface: { displayName: "Vaultwire" },
				plugins: [
					{
						name: "vaultwire-memory",
						source: { ...source, version },
						policy: {
							installation: "AVAILABLE",
							authentication: "ON_INSTALL",
						},
						category: "Productivity",
					},
				],
			},
		],
	] as const) {
		await mkdir(dirname(join(market, path)), { recursive: true });
		await writeFile(join(market, path), JSON.stringify(value));
	}
	await run("git", ["add", "-A"], market);
	await run(
		"git",
		[
			"-c",
			"user.name=check",
			"-c",
			"user.email=check@example.invalid",
			"commit",
			"-qm",
			version,
		],
		market,
	);
}

/** Read-only npm registry with the {@link published} versions of the package. */
const registry = createServer(async (request, response) => {
	const path = (request.url ?? "").split("?")[0] ?? "";
	const address = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
	const version = published.find((item) => path.endsWith(`-${item}.tgz`));
	if (version) {
		response.end(await readFile(tarballOf(version)));
		return;
	}
	if (path !== `/${PACKAGE_NAME}`) {
		response.writeHead(404).end("{}");
		return;
	}
	const versions = await Promise.all(
		published.map(async (item) => {
			const manifest = JSON.parse(
				await readFile(join(root, item, "package/package.json"), "utf8"),
			);
			const digest = createHash("sha512")
				.update(await readFile(tarballOf(item)))
				.digest("base64");
			const dist = {
				tarball: `${address}/${PACKAGE_NAME}/-/${PACKAGE_NAME}-${item}.tgz`,
				integrity: `sha512-${digest}`,
			};
			return [item, { ...manifest, dist }] as const;
		}),
	);
	response.setHeader("content-type", "application/json");
	response.end(
		JSON.stringify({
			name: PACKAGE_NAME,
			"dist-tags": { latest: published.at(-1) },
			versions: Object.fromEntries(versions),
			time: Object.fromEntries(
				published.map((item) => [item, "2026-01-01T00:00:00.000Z"]),
			),
		}),
	);
});

/** Path of the tarball of one version. */
function tarballOf(version: string): string {
	return join(root, version, `${PACKAGE_NAME}-${version}.tgz`);
}

/** One step of a host. */
type Step = readonly [name: string, run: () => Promise<void>];

/** Check that Claude Code has `version` and that its MCP server starts. */
async function claudeHas(version: string): Promise<void> {
	need(await run("claude", ["plugin", "list"]), PLUGIN, version);
	need(await run("claude", ["mcp", "list"]), "vaultwire-memory", "Connected");
}

/** Check that Codex has `version`, its hooks wait for trust, and its MCP server has the tools. */
async function codexHas(version: string): Promise<void> {
	need(await run("codex", ["plugin", "list"]), PLUGIN, version);
	const hooks = JSON.stringify(await askCodex("hooks/list", { cwds: [work] }));
	need(hooks, "sessionStart", "userPromptSubmit", "postToolUse", "stop");
	need(hooks, '"trustStatus":"untrusted"');
	need(
		JSON.stringify(await askCodex("mcpServerStatus/list", {})),
		"vaultwire-memory",
		...TOOLS,
	);
}

/** Check that Pi has `version` and that the extension registers its tools without an error. */
async function piHas(version: string): Promise<void> {
	const installed = join(
		root,
		"home/.pi/agent/npm/node_modules",
		PACKAGE_NAME,
		"package.json",
	);
	need(await readFile(installed, "utf8"), `"version": "${version}"`);
	const probe = join(root, "probe.ts");
	await writeFile(
		probe,
		`export default (pi) => pi.on("session_start", () => {
			console.log(JSON.stringify({ probe: pi.getAllTools().map((tool) => tool.name) }));
		});`,
	);
	const tools = await ask(
		"pi",
		["--mode", "rpc", "--no-session", "-e", probe],
		[{ type: "get_state" }],
		(line) => line.probe,
	);
	need(JSON.stringify(tools), ...TOOLS);
}

/** Steps of each host. The commands are those of the package README. */
const HOSTS: Readonly<Record<string, readonly Step[]>> = {
	claude: [
		[
			"install",
			async () => {
				await run("claude", [
					"plugin",
					"install",
					"vaultwire-memory",
					"--marketplace",
					REPOSITORY_NAME,
				]);
				await claudeHas(VERSIONS[0]);
			},
		],
		[
			"update",
			async () => {
				await run("claude", ["plugin", "update", PLUGIN]);
				await claudeHas(VERSIONS[1]);
			},
		],
		[
			"remove",
			async () => {
				await run("claude", ["plugin", "marketplace", "remove", "vaultwire"]);
				if ((await run("claude", ["plugin", "list"])).includes(PLUGIN))
					throw new Error("The plugin is still there.");
			},
		],
	],
	codex: [
		[
			"install",
			async () => {
				await run("codex", ["plugin", "marketplace", "add", REPOSITORY_NAME]);
				await run("codex", ["plugin", "add", PLUGIN]);
				await codexHas(VERSIONS[0]);
			},
		],
		[
			"update",
			async () => {
				await run("codex", ["plugin", "marketplace", "upgrade", "vaultwire"]);
				await codexHas(VERSIONS[1]);
			},
		],
		[
			"remove",
			async () => {
				await run("codex", ["plugin", "remove", PLUGIN]);
				await run("codex", ["plugin", "marketplace", "remove", "vaultwire"]);
				if ((await run("codex", ["plugin", "list"])).includes(PLUGIN))
					throw new Error("The plugin is still there.");
			},
		],
	],
	pi: [
		[
			"install",
			async () => {
				await run("pi", ["install", `npm:${PACKAGE_NAME}`]);
				await piHas(VERSIONS[0]);
			},
		],
		[
			"update",
			async () => {
				await run("pi", ["update", "--extensions"]);
				await piHas(VERSIONS[1]);
			},
		],
		[
			"remove",
			async () => {
				await run("pi", ["remove", `npm:${PACKAGE_NAME}`]);
				if ((await run("pi", ["list"])).includes(PACKAGE_NAME))
					throw new Error("The package is still there.");
			},
		],
	],
};

/** Run the steps of every host for which `wanted` is true. Returns the failed step names. */
async function runSteps(wanted: (step: string) => boolean): Promise<string[]> {
	const failed: string[] = [];
	for (const [host, steps] of Object.entries(HOSTS)) {
		if (Bun.which(host) === null) {
			console.log(`skipped  ${host}: not installed`);
			continue;
		}
		for (const [step, action] of steps) {
			if (!wanted(step)) continue;
			try {
				await action();
				console.log(`passed   ${host} ${step}`);
			} catch (error) {
				failed.push(`${host} ${step}`);
				console.log(`FAILED   ${host} ${step}: ${(error as Error).message}`);
			}
		}
	}
	return failed;
}

try {
	for (const folder of ["home/.claude", "home/.codex", "tmp", "work", "market"])
		await mkdir(join(root, folder), { recursive: true });
	for (const version of VERSIONS) {
		await mkdir(join(root, version));
		await assemblePackage(join(root, version, "package"), version);
	}
	await new Promise<void>((resolve) =>
		registry.listen(0, "127.0.0.1", resolve),
	);
	const { port } = registry.address() as AddressInfo;
	await writeFile(
		join(root, "home/.npmrc"),
		`registry=http://127.0.0.1:${port}/\n`,
	);
	await writeFile(
		join(root, "home/.gitconfig"),
		["https://github.com/", "git@github.com:", "ssh://git@github.com/"]
			.flatMap((prefix) =>
				["", ".git"].map((end) => `${prefix}${REPOSITORY_NAME}${end}`),
			)
			.map((from) => `[url "file://${market}"]\n\tinsteadOf = ${from}\n`)
			.join(""),
	);
	// Claude Code starts no MCP server in a folder that the user does not trust.
	await writeFile(
		join(root, "home/.claude/.claude.json"),
		JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }),
	);
	await run("git", ["init", "-q", "-b", "main"], market);
	await writeMarketplace(VERSIONS[0]);
	const failed = await runSteps((step) => step === "install");
	published = VERSIONS;
	await writeMarketplace(VERSIONS[1]);
	failed.push(...(await runSteps((step) => step !== "install")));
	if (failed.length > 0) process.exitCode = 1;
} finally {
	registry.close();
	registry.closeAllConnections();
	await rm(root, { recursive: true, force: true });
}
