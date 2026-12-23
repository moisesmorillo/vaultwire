/**
 * Checks of the tarball that `scripts/build.ts` made. Each test uses the unpacked tarball in a
 * temporary folder with no `node_modules`, as a host does after an install.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	PACKAGE_FILES,
	PACKAGE_NAME,
	REPOSITORY,
} from "@memory-package/layout";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Folder of this workspace package. */
const workspace = fileURLToPath(new URL("../", import.meta.url));

/** Version in the workspace manifest, which the package must have. */
const { version } = JSON.parse(
	readFileSync(join(workspace, "package.json"), "utf8"),
) as { version: string };

/** Temporary folder of the unpacked package and of the memory home. */
let temporary: string;
/** Root of the unpacked package. */
let root: string;

beforeAll(async () => {
	temporary = await realpath(await mkdtemp(join(tmpdir(), "vw-package-")));
	execFileSync("tar", [
		"-xzf",
		join(workspace, "dist", `${PACKAGE_NAME}-${version}.tgz`),
		"-C",
		temporary,
	]);
	root = join(temporary, "package");
});

afterAll(async () => {
	await rm(temporary, { recursive: true, force: true });
});

/** Parsed JSON file of the package. */
function manifest(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(root, path), "utf8"));
}

/** Environment of a package process: its own memory home and no other memory setting. */
function environment(): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		HOME: temporary,
		VAULTWIRE_MEMORY_HOME: join(temporary, "memory"),
		VAULTWIRE_MEMORY_SECRET_STORE: "file",
	};
}

/** Run Node in the temporary folder. Returns the exit code and both outputs. */
function runNode(args: string[]): Promise<{ code: number; text: string }> {
	return new Promise((resolve) => {
		const child = spawn("node", args, { cwd: temporary, env: environment() });
		let text = "";
		child.stdout.on("data", (part) => {
			text += part;
		});
		child.stderr.on("data", (part) => {
			text += part;
		});
		child.stdin.end();
		child.once("close", (code) => resolve({ code: code ?? -1, text }));
	});
}

/** Start the MCP server of `host` and return its answers to `initialize` and `tools/list`. */
function askServer(
	host: string,
): Promise<{ version: string; tools: string[] }> {
	return new Promise((resolve, reject) => {
		const child = spawn("node", [join(root, `dist/${host}/mcp.js`)], {
			cwd: root,
			env: environment(),
			stdio: ["pipe", "pipe", "inherit"],
		});
		let text = "";
		let found = "";
		/** Send one JSON-RPC message. */
		const send = (message: object) =>
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
		child.once("error", reject);
		child.once("close", () => reject(new Error(`No answer: ${text}`)));
		child.stdout.on("data", (part) => {
			text += part;
			for (const line of text.split("\n").slice(0, -1)) {
				const { id, result } = JSON.parse(line);
				if (id === 1) found = result.serverInfo.version;
				if (id !== 2) continue;
				resolve({
					version: found,
					tools: result.tools.map((tool: { name: string }) => tool.name).sort(),
				});
				child.stdin.end();
			}
		});
		send({
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "test", version: "0" },
			},
		});
		send({ method: "notifications/initialized" });
		send({ id: 2, method: "tools/list" });
	});
}

describe("npm package", () => {
	it("holds the exact files", () => {
		const listed = execFileSync("find", [".", "-type", "f"], {
			cwd: root,
			encoding: "utf8",
		});
		expect(
			listed
				.trim()
				.split("\n")
				.map((path) => path.slice(2))
				.sort(),
		).toEqual([...PACKAGE_FILES].sort());
	});

	it("gives the source repository and one version everywhere", () => {
		expect(manifest("package.json")).toMatchObject({
			name: PACKAGE_NAME,
			version,
			license: "MIT",
			repository: { url: `git+${REPOSITORY}.git` },
		});
		for (const host of ["claude", "codex"])
			expect(manifest(`.${host}-plugin/plugin.json`).version).toBe(version);
	});

	it("names only files that exist", () => {
		const paths = ["claude", "codex"].flatMap((host) => {
			const { hooks, mcpServers, skills } = manifest(
				`.${host}-plugin/plugin.json`,
			);
			const named = [hooks, mcpServers].map((path) =>
				readFileSync(join(root, String(path)), "utf8"),
			);
			const scripts = named.flatMap((text) => text.match(/dist\/[\w./]+/g));
			expect(new Set(scripts)).toEqual(
				new Set([`dist/${host}/hook.js`, `dist/${host}/mcp.js`]),
			);
			return [hooks, mcpServers, skills, ...scripts].map(String);
		});
		const { bin, pi } = manifest("package.json") as {
			bin: Record<string, string>;
			pi: { extensions: string[]; skills: string[] };
		};
		paths.push(...Object.values(bin), ...pi.extensions, ...pi.skills);
		for (const path of paths)
			expect(existsSync(join(root, path)), path).toBe(true);
	});

	it.each(["claude", "codex"])("starts the %s MCP server", async (host) => {
		expect(await askServer(host)).toEqual({
			version,
			tools: ["memory_import", "memory_propose", "memory_recall"],
		});
	});

	it("registers the tools of the Pi extension", async () => {
		const script = `
			const { default: extension } = await import(process.argv[1]);
			const tools = [];
			await extension(new Proxy({}, { get: (_target, name) =>
				name === "registerTool" ? (tool) => tools.push(tool.name) : () => undefined }));
			console.log(tools.sort().join());`;
		expect(
			await runNode([
				"--input-type=module",
				"-e",
				script,
				join(root, "dist/pi/extension.js"),
			]),
		).toEqual({
			code: 0,
			text: "memory_import,memory_propose,memory_recall\n",
		});
	});

	it("runs the program and names npx in the enroll command", async () => {
		const repository = join(temporary, "repository");
		execFileSync("git", ["init", "-q", repository]);
		execFileSync("git", [
			"-C",
			repository,
			"remote",
			"add",
			"origin",
			"git@github.com:example/repo.git",
		]);
		const result = await new Promise<string>((resolve) => {
			const child = spawn(join(root, "dist/cli.js"), ["enroll"], {
				cwd: repository,
				env: environment(),
			});
			let text = "";
			child.stdout.on("data", (part) => {
				text += part;
			});
			child.stdin.end();
			child.once("close", (code) => resolve(`${code} ${text}`));
		});
		expect(result).toMatch(/^1 /);
		expect(result).toContain(
			`npx -y ${PACKAGE_NAME}@${version} enroll --origin https://`,
		);
	});
});

describe("placeholder", () => {
	it("has the package name, the repository and no code", async () => {
		const copy = join(temporary, "placeholder");
		await cp(join(workspace, "placeholder"), copy, { recursive: true });
		const [packed] = JSON.parse(
			execFileSync("npm", ["pack", "--json", "--dry-run"], {
				cwd: copy,
				encoding: "utf8",
			}),
		);
		expect(packed).toMatchObject({ name: PACKAGE_NAME, version: "0.0.0" });
		expect(packed.files.map((file: { path: string }) => file.path)).toEqual([
			"README.md",
			"package.json",
		]);
		const placeholder = JSON.parse(
			readFileSync(join(copy, "package.json"), "utf8"),
		);
		expect(placeholder.repository).toEqual(manifest("package.json").repository);
	});
});
