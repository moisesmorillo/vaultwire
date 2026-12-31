import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Reads repository text for offline product-name checks. */
function repositoryText(path: string): string {
	return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("Vaultwire product labels and package names", () => {
	it("uses the approved root and published workspace package names", () => {
		const root = JSON.parse(repositoryText("package.json"));
		const plugin = JSON.parse(repositoryText("apps/plugin/package.json"));
		const worker = JSON.parse(repositoryText("apps/worker/package.json"));
		const protocol = JSON.parse(
			repositoryText("packages/protocol/package.json"),
		);
		const tooling = JSON.parse(repositoryText("tooling/package.json"));
		const lock = repositoryText("bun.lock");

		expect(root.name).toBe("vaultwire");
		expect(plugin.name).toBe("@vaultwire/plugin");
		expect(worker.name).toBe("@vaultwire/worker");
		expect(protocol.name).toBe("@vaultwire/protocol");
		expect(tooling.name).toBe("@vaultwire/tooling");
		expect(plugin.dependencies).toHaveProperty(
			"@vaultwire/protocol",
			"workspace:*",
		);
		expect(worker.dependencies).toHaveProperty(
			"@vaultwire/protocol",
			"workspace:*",
		);
		expect(lock).toMatch(/"": \{\s*"name": "vaultwire"/);
		expect(lock).toMatch(/"apps\/plugin": \{\s*"name": "@vaultwire\/plugin"/);
		expect(lock).toMatch(/"apps\/worker": \{\s*"name": "@vaultwire\/worker"/);
		expect(lock).toMatch(
			/"packages\/protocol": \{\s*"name": "@vaultwire\/protocol"/,
		);
		expect(lock).toMatch(/"tooling": \{\s*"name": "@vaultwire\/tooling"/);
	});

	it("uses Vaultwire package filters and public tooling imports", () => {
		const root = repositoryText("package.json");
		const workflow = repositoryText(".github/workflows/check.yml");
		const protocolConfig = repositoryText("packages/protocol/vitest.config.ts");
		const pluginConfig = repositoryText("apps/plugin/vitest.config.ts");
		const workerConfig = repositoryText("apps/worker/tooling/vitest-config.ts");

		expect(root).toContain("@vaultwire/*");
		expect(workflow).toContain("@vaultwire/worker");
		expect(protocolConfig).toContain("@vaultwire/tooling/vite-aliases");
		expect(pluginConfig).toContain("@vaultwire/tooling/vite-aliases");
		expect(workerConfig).toContain("@vaultwire/tooling/vite-aliases");
	});

	it("separates historical vault evidence from current cutover duties", () => {
		const api = repositoryText("docs/api/worker.md");
		const readme = repositoryText("README.md");

		expect(api).toContain("`VAULT_OBJECT_NAME` to `vaultwire`");
		expect(api).toContain("It does not use a cutover-secret guard.");
		expect(api).not.toContain(["docs/api/", "f2.md"].join(""));
		expect(readme).toContain("# Vaultwire");
		expect(readme).not.toContain("so no data migration is needed.");
	});

	it("uses Vaultwire in current plugin and owner-facing labels", () => {
		const settings = repositoryText("apps/plugin/src/settings.ts");
		const plugin = repositoryText("apps/plugin/src/main.ts");
		const pluginTexts = repositoryText("apps/plugin/src/ui/texts.ts");
		const ownerConsole = repositoryText("apps/console/src/texts.ts");
		const pageTexts = repositoryText(
			"apps/worker/src/transport/pages/texts.ts",
		);
		const pageShell = repositoryText(
			"apps/worker/src/transport/pages/shell.ts",
		);
		const mcp = repositoryText("apps/worker/src/transport/mcp.ts");
		const oauth = repositoryText(
			"apps/worker/src/infrastructure/auth/oauth.ts",
		);
		const readme = repositoryText("README.md");

		expect(settings).toContain('"vw-h1 vw-plug-title", "Vaultwire"');
		expect(settings).toContain("https://vaultwire.mmorillo.dev");
		expect(plugin).toContain(
			'DEFAULT_SERVER_URL = "https://vaultwire.mmorillo.dev"',
		);
		expect(pluginTexts).toContain("Vaultwire kept your version");
		expect(ownerConsole).toContain('"app.title": "Vaultwire · Owner console"');
		expect(repositoryText("apps/console/src/shell.tsx")).toMatch(
			/class="vw-brand">[\s\S]{0,120}Vaultwire\s*<\/span>/,
		);
		expect(pageTexts).toContain(
			'consentTitle: "Authorize {client} · Vaultwire"',
		);
		expect(pageShell).toContain('BRAND_NAME = "Vaultwire"');
		expect(mcp).toMatch(
			/const identity: Implementation = \{\s*name: "vaultwire",\s*version: "1\.0\.0",?\s*\};/,
		);
		expect(mcp).toMatch(/new McpServer\(\s*mcpServerInfo\(/);
		expect(mcp).toContain('DEFAULT_MCP_SERVER_TITLE = "Vaultwire";');
		expect(oauth).toContain('resource_name: "Vaultwire"');
		expect(readme).toContain("# Vaultwire");
		expect(readme).toContain(
			"Self-hosted vault sync and storage, with MCP tools for AI agents.",
		);
	});
});
