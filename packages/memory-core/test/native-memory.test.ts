import {
	lstat,
	mkdir,
	readFile,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { runCli } from "@memory-core/cli";
import { tempDir, testRuntime } from "@memory-core/test-fixtures/service";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

/** Direct both host settings paths to disposable folders, even for invalid commands. */
async function fixture(installed = true) {
	const cwd = await tempDir();
	const runtime = await testRuntime();
	const claude = join(cwd, "claude");
	const codex = join(cwd, "codex");
	vi.stubEnv("CLAUDE_CONFIG_DIR", claude);
	vi.stubEnv("CODEX_HOME", codex);
	if (installed) {
		await mkdir(claude);
		await mkdir(codex);
	}
	/** Capture each output line and the exit code from the public command. */
	async function run(...args: string[]) {
		const lines: string[] = [];
		const code = await runCli(["native-memory", ...args], runtime, {
			cwd,
			output: { print: (line) => lines.push(line) },
		});
		return { code, lines };
	}
	return {
		cwd,
		claude,
		codex,
		json: join(claude, "settings.json"),
		toml: join(codex, "config.toml"),
		run,
	};
}

/** Only changes need a session reminder. */
const reminder = "The change applies to new sessions.";

it("appends the Claude key and removes it without sorting other keys", async () => {
	const { json, run } = await fixture();
	const original = '{\n  "z": 1,\n  "a": true\n}\n';
	await writeFile(json, original);
	expect(await run("off", "--host", "claude")).toEqual({
		code: 0,
		lines: ["Claude Code: off", reminder],
	});
	expect(await readFile(json, "utf8")).toBe(
		'{\n  "z": 1,\n  "a": true,\n  "autoMemoryEnabled": false\n}\n',
	);
	expect(await run("status", "--host", "claude")).toEqual({
		code: 0,
		lines: ["Claude Code: off"],
	});
	expect(await run("on", "--host", "claude")).toEqual({
		code: 0,
		lines: ["Claude Code: on", reminder],
	});
	expect(await readFile(json, "utf8")).toBe(original);
});

it("keeps numeric key order and exact numbers in unrelated Claude fields", async () => {
	const { json, run } = await fixture();
	const original =
		'{\n  "z": [1, {"autoMemoryEnabled": true}],\n  "1": 9007199254740993\n}\n';
	await writeFile(json, original);
	expect((await run("off", "--host", "claude")).code).toBe(0);
	expect((await run("on", "--host", "claude")).code).toBe(0);
	expect(await readFile(json, "utf8")).toBe(original);
});

it("keeps default-on files and ignores a table inside a Codex string", async () => {
	const { json, toml, run } = await fixture();
	const config = 'instructions = """\n[memories]\nuse_memories = false\n"""\n';
	await writeFile(toml, config);
	expect(await run("on")).toEqual({
		code: 0,
		lines: ["Claude Code: on", "Codex: on", "Pi: no native memory", reminder],
	});
	await expect(stat(json)).rejects.toMatchObject({ code: "ENOENT" });
	expect(await readFile(toml, "utf8")).toBe(config);
	expect((await run("off")).code).toBe(0);
	expect(await readFile(toml, "utf8")).toBe(
		`${config}[memories]\ngenerate_memories = false\nuse_memories = false\n`,
	);
});

it("changes only the Codex booleans and keeps comments, spacing and line endings", async () => {
	const { toml, run } = await fixture();
	const original =
		"[memories] # local\r\n# keep\r\ngenerate_memories=true # generate\r\nuse_memories = true\r\n[other]\r\nuse_memories=true";
	await writeFile(toml, original);
	expect((await run("off", "--host", "codex")).code).toBe(0);
	expect(await readFile(toml, "utf8")).toBe(
		original.replace("=true ", "=false ").replace("= true", "= false"),
	);
	expect((await run("status", "--host", "codex")).lines).toEqual([
		"Codex: off",
	]);
	expect((await run("on", "--host", "codex")).code).toBe(0);
	expect(await readFile(toml, "utf8")).toBe(original);
});

it.each([
	[
		'model = "x"',
		'model = "x"\n[memories]\ngenerate_memories = false\nuse_memories = false\n',
	],
	[
		"[memories]\nuse_memories = false\n[next]\n",
		"[memories]\nuse_memories = false\ngenerate_memories = false\n[next]\n",
	],
])("adds missing Codex settings to %s", async (before, after) => {
	const { toml, run } = await fixture();
	await writeFile(toml, before);
	expect((await run("status", "--host", "codex")).lines).toEqual(["Codex: on"]);
	expect((await run("off", "--host", "codex")).code).toBe(0);
	expect(await readFile(toml, "utf8")).toBe(after);
});

it("keeps the symbolic link, target mode and second off bytes", async () => {
	const { cwd, json, run } = await fixture();
	const target = join(cwd, "dotfile");
	await writeFile(target, "{}", { mode: 0o600 });
	await symlink("../dotfile", json);
	expect((await run("off")).code).toBe(0);
	expect((await lstat(json)).isSymbolicLink()).toBe(true);
	const first = await readFile(target, "utf8");
	expect(JSON.parse(first)).toEqual({ autoMemoryEnabled: false });
	expect((await run("off")).code).toBe(0);
	expect(await readFile(target, "utf8")).toBe(first);
	expect((await stat(target)).mode & 0o777).toBe(0o600);
});

it("refuses invalid JSON and still configures Codex", async () => {
	const { json, toml, run } = await fixture();
	await writeFile(json, "{");
	expect(await run("off")).toEqual({
		code: 1,
		lines: [
			"Claude Code: refused",
			"Codex: off",
			"Pi: no native memory",
			reminder,
		],
	});
	expect(await readFile(json, "utf8")).toBe("{");
	expect(await readFile(toml, "utf8")).toContain("use_memories = false");
});

it.each([
	"[memories",
	"not toml",
	"[other]\n[other]",
	"[memories.use_memories]\nvalue = true",
	"[memories]\nuse_memories = nope",
	'model = "unterminated',
])("refuses malformed TOML: %s", async (text) => {
	const { toml, run } = await fixture();
	await writeFile(toml, text);
	expect((await run("off", "--host", "codex")).code).toBe(1);
	expect(await readFile(toml, "utf8")).toBe(text);
});

it("skips absent folders and reports Pi without a file", async () => {
	const { claude, codex, run } = await fixture(false);
	expect(await run("off")).toEqual({
		code: 0,
		lines: [
			"Claude Code: not installed",
			"Codex: not installed",
			"Pi: no native memory",
			reminder,
		],
	});
	for (const path of [claude, codex])
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
	expect(await run("status", "--host", "pi")).toEqual({
		code: 0,
		lines: ["Pi: no native memory"],
	});
});

it("refuses bad usage before any write", async () => {
	const { run } = await fixture();
	for (const args of [
		["off", "--host", "other"],
		["off", "--host"],
		["delete"],
		[],
	])
		expect((await run(...args)).code).toBe(2);
});
