import {
	isMemoryCaptureKeyInWindow,
	memoryRoleForScopes,
	normalizeGitRemote,
} from "@protocol/codecs/memory";
import {
	MemoryAuthorizationContextSchema,
	MemoryCaptureKeySchema,
	MemoryCaptureOutcomeSchema,
	MemoryErrorSchema,
	MemoryHandshakeRequestSchema,
	MemoryHandshakeResultSchema,
	MemoryRecallRequestSchema,
	MemoryRecallResultSchema,
	MemoryRemoteKeySchema,
	MemoryScopeSchema,
} from "@protocol/schemas/memory";
import { describe, expect, it } from "vitest";

/** Fixture vault epoch for ETags and capture requests. */
const EPOCH = "a".repeat(32);
/** One day in milliseconds. */
const DAY = 86_400_000;
/** Fixed server clock in Unix milliseconds for window tests. */
const NOW = Date.UTC(2026, 11, 13);

/** Builds a canonical lowercase UUIDv7 whose timestamp field is `at` milliseconds. */
function uuidV7At(at: number): string {
	const hex = at.toString(16).padStart(12, "0");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-0123456789ab`;
}

describe("normalizeGitRemote", () => {
	it.each([
		["git@github.com:Vaultwire-Org/Vault.Wire.git"],
		["git@github.com:Vaultwire-Org/Vault.Wire"],
		["ssh://git@github.com/Vaultwire-Org/Vault.Wire.git"],
		["ssh://git@github.com:22/Vaultwire-Org/Vault.Wire.git"],
		["https://github.com/Vaultwire-Org/Vault.Wire.git"],
		["https://github.com/Vaultwire-Org/Vault.Wire/"],
		["https://github.com:443/Vaultwire-Org/Vault.Wire"],
		["https://GitHub.com/Vaultwire-Org/Vault.Wire.git/"],
	])("normalizes %s to one identity", (remote) => {
		expect(normalizeGitRemote(remote)).toEqual({
			ok: true,
			remote: {
				host: "github.com",
				owner: "Vaultwire-Org",
				repo: "Vault.Wire",
				key: "github.com/vaultwire-org/vault.wire",
				display: "github.com/Vaultwire-Org/Vault.Wire",
			},
		});
	});

	it.each([
		"git@Git.Forge-1.example:Org/Repo.git",
		"https://Git.Forge-1.example/Org/Repo.git",
		"ssh://git@Git.Forge-1.example:22/Org/Repo.git",
	])("normalizes a self-hosted remote %s", (remote) => {
		expect(normalizeGitRemote(remote)).toEqual({
			ok: true,
			remote: {
				host: "git.forge-1.example",
				owner: "Org",
				repo: "Repo",
				key: "git.forge-1.example/org/repo",
				display: "git.forge-1.example/Org/Repo",
			},
		});
	});

	it("accepts 253 host characters but not 254", () => {
		const host = `${"a".repeat(63)}.`.repeat(3) + "b".repeat(61);
		expect(normalizeGitRemote(`https://${host}/org/repo`).ok).toBe(true);
		expect(normalizeGitRemote(`https://${host}b/org/repo`)).toEqual({
			ok: false,
			reason: "unknown_host",
		});
	});

	it("gives one key to spellings that differ only in case", () => {
		const upper = normalizeGitRemote("git@github.com:ORG/REPO.git");
		const lower = normalizeGitRemote("https://github.com/org/repo");
		expect(upper.ok && lower.ok && upper.remote.key === lower.remote.key).toBe(
			true,
		);
	});

	it.each([
		"https://user:s3cr3t-token@github.com/org/repo.git",
		"https://x-access-token:s3cr3t-token@github.com/org/repo",
		"ssh://s3cr3t-token@github.com/org/repo.git",
	])("strips credentials and never returns them for %s", (remote) => {
		const result = normalizeGitRemote(remote);
		expect(result.ok).toBe(true);
		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("s3cr3t");
		expect(serialized).not.toContain("user");
		expect(serialized).not.toContain("x-access-token");
	});

	it.each([
		["origin", "local_path"],
		["./repo", "local_path"],
		["../repo", "local_path"],
		["/Users/owner/repo", "local_path"],
		["file:///Users/owner/repo", "unsupported_scheme"],
		["http://github.com/org/repo", "unsupported_scheme"],
		["git://github.com/org/repo", "unsupported_scheme"],
		["https://localhost/org/repo", "unknown_host"],
		["git@192.0.2.1:org/repo.git", "unknown_host"],
		["git@forge:org/repo.git", "unknown_host"],
		["https://git..example/org/repo", "unknown_host"],
		["https://-git.example/org/repo", "unknown_host"],
		["git@git.example-:org/repo", "unknown_host"],
		[`https://${"a".repeat(64)}.example/org/repo`, "unknown_host"],
		["https://github.com/org/../repo", "malformed"],
		["https://github.com/org/./repo", "malformed"],
		["https://github.com/org", "malformed"],
		["https://github.com/org/repo/extra", "malformed"],
		["https://github.com/org/repo?x=1", "malformed"],
		["https://github.com/org/repo#main", "malformed"],
		["https://github.com/org%2Frepo", "malformed"],
		["https://github.com/org/re%2e%2e", "malformed"],
		["https://github.com\\org\\repo", "malformed"],
		["https://github.com:8443/org/repo", "malformed"],
		["ssh://git@github.com:2222/org/repo", "malformed"],
		["git@github.com:/org/repo.git", "malformed"],
		["git@github.com:org/.git", "malformed"],
		["https://github.com/org/repo\n", "malformed"],
		[" https://github.com/org/repo", "malformed"],
		["", "malformed"],
		[`https://github.com/org/${"r".repeat(3000)}`, "malformed"],
	])("refuses %s as %s", (remote, reason) => {
		expect(normalizeGitRemote(remote)).toEqual({ ok: false, reason });
	});

	it.each([
		"https://gitlab.com/org/repo",
		"git@example.com:org/repo.git",
		"https://www.github.com/org/repo",
		"https://github.com.evil.example/org/repo",
	])("enforces an explicit host list for %s", (remote) => {
		expect(normalizeGitRemote(remote, ["github.com"])).toEqual({
			ok: false,
			reason: "unknown_host",
		});
	});

	it("accepts a host on the caller's list", () => {
		expect(
			normalizeGitRemote("https://gitlab.com/org/repo", ["gitlab.com"]),
		).toMatchObject({ ok: true, remote: { key: "gitlab.com/org/repo" } });
	});
});

describe("memoryRoleForScopes", () => {
	it.each([
		[["memory:recall"], "recall"],
		[["memory:capture", "memory:recall"], "adapter"],
		[["memory:recall", "memory:capture"], "adapter"],
		[["memory:import"], "importer"],
		[[], null],
		[["memory:capture"], null],
		[["memory:recall", "memory:import"], null],
		[["memory:capture", "memory:import"], null],
		[["memory:recall", "memory:capture", "memory:import"], null],
		[["memory:recall", "vault:read"], null],
		[["vault:read"], null],
		[["memory:recall", "memory:recall"], null],
	])("maps %j to %s", (scopes, role) => {
		expect(memoryRoleForScopes(scopes)).toBe(role);
	});
});

describe("memory capture keys", () => {
	it("accepts only canonical lowercase UUIDv7 keys", () => {
		expect(MemoryCaptureKeySchema.safeParse(uuidV7At(NOW)).success).toBe(true);
		expect(
			MemoryCaptureKeySchema.safeParse(uuidV7At(NOW).toUpperCase()).success,
		).toBe(false);
		expect(
			MemoryCaptureKeySchema.safeParse("0190c0de-0000-4abc-8def-0123456789ab")
				.success,
		).toBe(false);
		expect(MemoryCaptureKeySchema.safeParse("opaque-agent-key").success).toBe(
			false,
		);
	});

	it.each([
		[0, true],
		[25 * DAY, true],
		[25 * DAY + 1, false],
		[26 * DAY, false],
		[30 * DAY, false],
		[31 * DAY, false],
		[-5 * 60_000, true],
		[-5 * 60_000 - 1, false],
	])("judges a key %i ms old as inside the window: %s", (age, inside) => {
		expect(isMemoryCaptureKeyInWindow(uuidV7At(NOW - age), NOW)).toBe(inside);
	});
});

describe("memory wire schemas", () => {
	it("keeps memory scopes apart from vault scopes", () => {
		expect(MemoryScopeSchema.options).toEqual([
			"memory:recall",
			"memory:capture",
			"memory:import",
		]);
		expect(
			MemoryAuthorizationContextSchema.safeParse({
				client_id: "c",
				grant_id: "g",
				scopes: ["vault:read"],
			}).success,
		).toBe(false);
		expect(
			MemoryAuthorizationContextSchema.parse({
				client_id: "c",
				grant_id: "g",
				scopes: ["memory:recall", "memory:capture"],
			}).scopes,
		).toEqual(["memory:capture", "memory:recall"]);
	});

	it("binds a handshake to a remote and never to a folder path", () => {
		expect(
			MemoryHandshakeRequestSchema.safeParse({
				remote: "git@github.com:org/repo.git",
				session: "session-0001",
			}).success,
		).toBe(true);
		expect(
			MemoryHandshakeRequestSchema.safeParse({
				remote: "git@github.com:org/repo.git",
				session: "session-0001",
				path: "/Users/owner/repo",
			}).success,
		).toBe(false);
		expect(
			MemoryHandshakeResultSchema.safeParse({
				epoch: EPOCH,
				project_id: "b".repeat(32),
				scope_label: "github.com/org/repo",
			}).success,
		).toBe(true);
	});

	it("accepts a work recall, and not together with a host budget", () => {
		const work = {
			query: "x",
			session: "session-0001",
			turn: 1,
			kind: "work",
		};
		expect(MemoryRecallRequestSchema.safeParse(work).success).toBe(true);
		for (const patch of [{ budget_ms: 0 }, { kind: "automatic" }, { other: 1 }])
			expect(
				MemoryRecallRequestSchema.safeParse({ ...work, ...patch }).success,
			).toBe(false);
	});

	it("bounds recall query text at 512 UTF-8 bytes and results at three snippets", () => {
		const request = { query: "x", session: "session-0001", turn: 0 };
		expect(MemoryRecallRequestSchema.safeParse(request).success).toBe(true);
		expect(
			MemoryRecallRequestSchema.safeParse({
				...request,
				query: "é".repeat(257),
			}).success,
		).toBe(false);
		const snippet = {
			memory_id: uuidV7At(NOW),
			scope: "project",
			scope_label: "github.com/org/repo",
			etag: `"${EPOCH}.1"`,
			condition: "c",
			conclusion: "f",
		};
		const result = {
			epoch: EPOCH,
			snippets: [snippet, snippet, snippet],
			coverage: "complete",
			semantic_coverage: "disabled",
		};
		expect(MemoryRecallResultSchema.safeParse(result).success).toBe(true);
		expect(
			MemoryRecallResultSchema.safeParse({
				...result,
				snippets: [snippet, snippet, snippet, snippet],
			}).success,
		).toBe(false);
		expect(
			MemoryRecallResultSchema.safeParse({
				...result,
				snippets: [{ ...snippet, conclusion: "x".repeat(1024) }],
			}).success,
		).toBe(false);
	});

	it("gives an ETag to every written outcome and none to retired", () => {
		const etag = `"${EPOCH}.2"`;
		const id = uuidV7At(NOW);
		for (const outcome of [
			{ result: "created", memory_id: id, etag },
			{ result: "duplicate", memory_id: id, etag },
			{ result: "replaced", memory_id: id, etag, supersedes: uuidV7At(1) },
			{ result: "retired" },
		])
			expect(MemoryCaptureOutcomeSchema.safeParse(outcome).success).toBe(true);
		expect(
			MemoryCaptureOutcomeSchema.safeParse({ result: "retired", etag }).success,
		).toBe(false);
		expect(
			MemoryCaptureOutcomeSchema.safeParse({ result: "created", memory_id: id })
				.success,
		).toBe(false);
	});

	it("carries a conflict ID only on a conflict refusal", () => {
		expect(
			MemoryErrorSchema.safeParse({
				error: "conflict",
				message: "Stale head",
				conflict_id: uuidV7At(NOW),
			}).success,
		).toBe(true);
		expect(
			MemoryErrorSchema.safeParse({ error: "conflict", message: "Stale head" })
				.success,
		).toBe(false);
		expect(
			MemoryErrorSchema.safeParse({
				error: "unbound",
				message: "No binding",
				conflict_id: uuidV7At(NOW),
			}).success,
		).toBe(false);
	});
});

describe("MemoryRemoteKeySchema", () => {
	it("accepts every key that normalizeGitRemote produces", () => {
		for (const remote of [
			"git@github.com:Org/Repo.git",
			"https://github.com/my-org/my.repo_1",
			"ssh://git@github.com/Org/Repo.git",
		]) {
			const normalized = normalizeGitRemote(remote);
			expect(normalized.ok).toBe(true);
			if (normalized.ok)
				expect(
					MemoryRemoteKeySchema.safeParse(normalized.remote.key).success,
				).toBe(true);
		}
	});

	it("rejects a value that is not a normalized remote key", () => {
		for (const value of [
			"github.com/Org/Repo",
			"github.com/org",
			"github.com/org/repo/extra",
			"github.com/../repo",
			"github.com/org/.",
			"github.com/org repo/x",
			`github.com/org/${"r".repeat(600)}`,
			"",
		])
			expect(MemoryRemoteKeySchema.safeParse(value).success).toBe(false);
	});
});
