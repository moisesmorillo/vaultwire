import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCli } from "@memory-core/cli";
import { normalizeOrigin } from "@memory-core/enroll";
import { pkcePair, uuidV7 } from "@memory-core/ids";
import { resolveMemoryDirectories } from "@memory-core/runtime";
import {
	makeRepository,
	tempDir,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { MEMORY_PROPOSE_TOOL, MEMORY_RECALL_TOOL } from "@memory-core/tools";
import {
	isMemoryCaptureKeyInWindow,
	MemoryCaptureKeySchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** Random source that returns bytes of one fixed value. */
function filled(value: number) {
	return (size: number) => new Uint8Array(size).fill(value);
}

describe("uuidV7", () => {
	it("makes a canonical key that the server accepts at its creation time", () => {
		const now = Date.UTC(2026, 11, 13);
		for (const value of [0x00, 0xff, 0x5a]) {
			const key = uuidV7(now, filled(value));
			expect(MemoryCaptureKeySchema.safeParse(key).success).toBe(true);
			expect(isMemoryCaptureKeyInWindow(key, now)).toBe(true);
		}
	});
});

describe("pkcePair", () => {
	it("makes an S256 challenge of a 43-character verifier", () => {
		const { verifier, challenge } = pkcePair(filled(7));
		expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(challenge).not.toBe(verifier);
	});
});

describe("normalizeOrigin", () => {
	it.each([
		["https://vault.example.test", "https://vault.example.test"],
		["https://vault.example.test/", "https://vault.example.test"],
		["http://127.0.0.1:8787", "http://127.0.0.1:8787"],
		["http://localhost:8787", "http://localhost:8787"],
		["http://vault.example.test", null],
		["https://vault.example.test/mcp", null],
		["https://user:pw@vault.example.test", null],
		["https://vault.example.test?x=1", null],
		["not a url", null],
	])("normalizes %s", (input, expected) => {
		expect(normalizeOrigin(input)).toBe(expected);
	});
});

describe("resolveMemoryDirectories", () => {
	it("keeps every store outside the checkout", () => {
		expect(resolveMemoryDirectories({}, "darwin", "/home/u")).toEqual({
			config: "/home/u/Library/Application Support/vaultwire-memory/config",
			state: "/home/u/Library/Application Support/vaultwire-memory/state",
		});
		expect(resolveMemoryDirectories({}, "linux", "/home/u")).toEqual({
			config: "/home/u/.config/vaultwire-memory",
			state: "/home/u/.local/state/vaultwire-memory",
		});
		expect(
			resolveMemoryDirectories(
				{ VAULTWIRE_MEMORY_HOME: "/run/secrets/m" },
				"linux",
				"/h",
			),
		).toEqual({
			config: "/run/secrets/m/config",
			state: "/run/secrets/m/state",
		});
	});
});

describe("tool definitions", () => {
	it("exposes strict JSON Schemas for memory_propose and memory_recall", () => {
		const propose = MEMORY_PROPOSE_TOOL.inputSchema as {
			required: string[];
			additionalProperties: boolean;
		};
		expect(propose.additionalProperties).toBe(false);
		expect(propose.required).toEqual(
			expect.arrayContaining([
				"schema_version",
				"kind",
				"condition",
				"learning",
				"evidence",
				"source",
				"recalled_ids",
			]),
		);
		expect(propose.required).not.toContain("replaces");
		const recall = MEMORY_RECALL_TOOL.inputSchema as { required: string[] };
		expect(recall.required).toEqual(["query"]);
		expect(MEMORY_PROPOSE_TOOL.description).not.toMatch(/saved/i);
		expect(MEMORY_PROPOSE_TOOL.description).toContain(
			"A cited test command must run alone, with no pipe, ;, ||, & or redirection that hides its exit status.",
		);
	});
});

describe("runCli", () => {
	it("prints usage for an unknown command and status for an unbound checkout", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const lines: string[] = [];
		const output = { print: (line: string) => lines.push(line) };
		expect(await runCli(["nope"], runtime, { cwd: path, output })).toBe(2);
		expect(lines[0]).toContain("Usage: vaultwire-memory");
		lines.length = 0;
		expect(await runCli(["status"], runtime, { cwd: path, output })).toBe(0);
		expect(lines).toEqual([
			"Not active: unbound.",
			"Staged: 0. Unresolved: 0.",
		]);
		lines.length = 0;
		expect(await runCli(["disconnect"], runtime, { cwd: path, output })).toBe(
			1,
		);
		expect(lines[0]).toBe("not_bound, not_attempted, 0 staged removed.");
	});
});

describe("vaultwire-memory bin", () => {
	it("declares the bin entry and prints the usage without arguments", async () => {
		const root = fileURLToPath(new URL("../", import.meta.url));
		const manifest = JSON.parse(
			readFileSync(`${root}package.json`, "utf8"),
		) as { bin?: Record<string, string> };
		const entry = manifest.bin?.["vaultwire-memory"];
		expect(entry).toBe("./src/bin.ts");
		expect(readFileSync(`${root}${entry}`, "utf8")).toMatch(
			/^#!\/usr\/bin\/env /,
		);
		const result = spawnSync("bun", [`${root}${entry}`], {
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, VAULTWIRE_MEMORY_HOME: await tempDir() },
		});
		expect(result.status).toBe(2);
		expect(result.stdout).toContain("Usage: vaultwire-memory <command>");
	});
});
