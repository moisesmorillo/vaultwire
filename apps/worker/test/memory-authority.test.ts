import {
	decideMemoryHandshake,
	decideMemoryRecallAuthority,
	type MemoryGrantSnapshot,
	memoryDisplayPath,
} from "@worker/application/memory";
import { describe, expect, it } from "vitest";

/** Project ID of the bound fixture grant. */
const PROJECT = "a".repeat(32);

/** An active adapter grant pinned to `github.com/org/repo`. */
const BOUND: MemoryGrantSnapshot = {
	role: "adapter",
	projectId: PROJECT,
	remoteKey: "github.com/org/repo",
	projectState: "active",
	aliasState: "active",
	aliasProjectId: PROJECT,
	aliasGeneration: 1,
	enrollmentAliasGeneration: 1,
};

/** Decide one handshake with defaults for a valid adapter request. */
function decide(
	overrides: Partial<Parameters<typeof decideMemoryHandshake>[0]> = {},
) {
	return decideMemoryHandshake({
		revoked: false,
		grant: BOUND,
		tokenScopes: ["memory:capture", "memory:recall"],
		remote: "git@github.com:Org/Repo.git",
		...overrides,
	});
}

describe("decideMemoryHandshake", () => {
	it("refuses a grant from before an alias withdrawal, even after re-approval", () => {
		expect(decide({ grant: { ...BOUND, aliasGeneration: 2 } })).toEqual({
			ok: false,
			code: "binding_mismatch",
		});
	});

	it("accepts any spelling of the pinned remote", () => {
		expect(decide()).toEqual({ ok: true, projectId: PROJECT });
		expect(decide({ remote: "https://github.com/org/repo" })).toEqual({
			ok: true,
			projectId: PROJECT,
		});
	});

	it("checks authority before it reads the presented remote", () => {
		expect(decide({ revoked: true, remote: "not a remote" })).toEqual({
			ok: false,
			code: "revoked",
		});
		expect(decide({ grant: null, remote: "not a remote" })).toEqual({
			ok: false,
			code: "unbound",
		});
		expect(
			decide({
				grant: { ...BOUND, projectState: "suspended" },
				remote: "not a remote",
			}),
		).toEqual({ ok: false, code: "unbound" });
	});

	it("needs the recall scope and a project role", () => {
		expect(decide({ tokenScopes: ["memory:capture"] })).toEqual({
			ok: false,
			code: "forbidden_scope",
		});
		expect(
			decide({
				grant: {
					...BOUND,
					role: "importer",
					projectId: null,
					remoteKey: null,
				},
				tokenScopes: ["memory:recall"],
			}),
		).toEqual({ ok: false, code: "forbidden_scope" });
	});

	it("refuses a remote that does not normalize", () => {
		expect(decide({ remote: "/Users/owner/repo" })).toEqual({
			ok: false,
			code: "remote_invalid",
		});
	});

	it("fails closed on a changed remote, also for another alias of the same project", () => {
		expect(decide({ remote: "git@github.com:org/other.git" })).toEqual({
			ok: false,
			code: "binding_mismatch",
		});
	});

	it("fails closed when the pinned alias is withdrawn or moved", () => {
		expect(decide({ grant: { ...BOUND, aliasState: "withdrawn" } })).toEqual({
			ok: false,
			code: "binding_mismatch",
		});
		expect(
			decide({ grant: { ...BOUND, aliasProjectId: "b".repeat(32) } }),
		).toEqual({ ok: false, code: "binding_mismatch" });
		expect(decide({ grant: { ...BOUND, aliasState: null } })).toEqual({
			ok: false,
			code: "binding_mismatch",
		});
	});
});

describe("memoryDisplayPath", () => {
	it("keeps the original display folder when it is free", () => {
		expect(memoryDisplayPath("github.com/Org/Repo", PROJECT, () => false)).toBe(
			"github.com/Org/Repo",
		);
	});

	it("adds the full opaque ID on a collision and refuses a second collision", () => {
		const taken = new Set(["github.com/Org/Repo"]);
		expect(
			memoryDisplayPath("github.com/Org/Repo", PROJECT, (path) =>
				taken.has(path),
			),
		).toBe(`github.com/Org/Repo-${PROJECT}`);
		taken.add(`github.com/Org/Repo-${PROJECT}`);
		expect(
			memoryDisplayPath("github.com/Org/Repo", PROJECT, (path) =>
				taken.has(path),
			),
		).toBeNull();
	});
});

describe("decideMemoryRecallAuthority", () => {
	/** Decide one recall with defaults for a valid adapter request. */
	function recall(
		overrides: Partial<Parameters<typeof decideMemoryRecallAuthority>[0]> = {},
	) {
		return decideMemoryRecallAuthority({
			revoked: false,
			grant: BOUND,
			tokenScopes: ["memory:capture", "memory:recall"],
			recallEnabled: true,
			...overrides,
		});
	}

	it("accepts an adapter or recall grant with the pinned alias", () => {
		expect(recall()).toEqual({ ok: true, projectId: PROJECT });
		expect(
			recall({
				grant: { ...BOUND, role: "recall" },
				tokenScopes: ["memory:recall"],
			}),
		).toEqual({ ok: true, projectId: PROJECT });
	});

	it("refuses in the binding order", () => {
		expect(recall({ revoked: true, grant: null })).toEqual({
			ok: false,
			code: "revoked",
		});
		expect(recall({ grant: null, recallEnabled: false })).toEqual({
			ok: false,
			code: "unbound",
		});
		expect(
			recall({ tokenScopes: ["memory:capture"], recallEnabled: false }),
		).toEqual({ ok: false, code: "forbidden_scope" });
		expect(
			recall({
				grant: { ...BOUND, role: "importer" },
				tokenScopes: ["memory:recall"],
			}),
		).toEqual({ ok: false, code: "forbidden_scope" });
		expect(
			recall({
				recallEnabled: false,
				grant: { ...BOUND, projectState: "suspended" },
			}),
		).toEqual({ ok: false, code: "grant_disabled" });
		expect(recall({ grant: { ...BOUND, projectState: "suspended" } })).toEqual({
			ok: false,
			code: "unbound",
		});
		expect(recall({ grant: { ...BOUND, aliasState: "withdrawn" } })).toEqual({
			ok: false,
			code: "binding_mismatch",
		});
	});
});
