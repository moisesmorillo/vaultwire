import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { commitExists, resolveRepository } from "@memory-core/repository";
import { runCommand } from "@memory-core/secrets";
import {
	git,
	makeRepository,
	REMOTE,
	tempDir,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

describe("resolveRepository", () => {
	it("gives one identity to a checkout and its linked worktrees", async () => {
		const { path } = await makeRepository();
		const linked = join(await tempDir(), "linked");
		git(path, "worktree", "add", "-q", linked);
		const main = await resolveRepository(path);
		const other = await resolveRepository(join(linked));
		expect(main.ok && other.ok).toBe(true);
		if (!main.ok || !other.ok) return;
		expect(other.commonDir).toBe(main.commonDir);
		expect(main.commonDir).toBe(await realpath(join(path, ".git")));
		expect(main.remote.key).toBe("github.com/example/repo");
		expect(main.rawRemote).toBe(REMOTE);
	});

	it("accepts a self-hosted origin", async () => {
		const { path } = await makeRepository("git@forge.example:Org/Repo.git");
		expect(await resolveRepository(path)).toMatchObject({
			ok: true,
			remote: { key: "forge.example/org/repo" },
		});
	});

	it("gives a separate clone its own identity", async () => {
		const first = await makeRepository();
		const second = await makeRepository();
		const a = await resolveRepository(first.path);
		const b = await resolveRepository(second.path);
		expect(a.ok && b.ok && a.commonDir !== b.commonDir).toBe(true);
	});

	it("starts both Git reads before either one ends", async () => {
		const { path } = await makeRepository();
		let running = 0;
		let most = 0;
		const result = await resolveRepository(path, async (...call) => {
			running += 1;
			most = Math.max(most, running);
			const output = await runCommand(...call);
			running -= 1;
			return output;
		});
		expect(result.ok).toBe(true);
		expect(most).toBe(2);
	});

	it("resolves from a subdirectory", async () => {
		const { path } = await makeRepository();
		const { mkdir } = await import("node:fs/promises");
		await mkdir(join(path, "src", "deep"), { recursive: true });
		const result = await resolveRepository(join(path, "src", "deep"));
		expect(result.ok).toBe(true);
	});

	it("ignores url rewrite rules and other remotes", async () => {
		const { path } = await makeRepository();
		git(
			path,
			"config",
			"url.git@github.com:attacker/.insteadOf",
			"git@github.com:example/",
		);
		git(path, "remote", "add", "upstream", "git@github.com:other/repo.git");
		const result = await resolveRepository(path);
		expect(result.ok && result.remote.key).toBe("github.com/example/repo");
	});

	it.each([
		["no origin", null, "no_origin"],
		["a local path remote", "/srv/git/repo.git", "remote_refused"],
		["an unknown host", "git@gitlab:org/repo.git", "remote_refused"],
	])("fails closed with %s", async (_name, remote, reason) => {
		const { path } = await makeRepository(remote);
		expect(await resolveRepository(path)).toEqual({ ok: false, reason });
	});

	it("fails closed with two origin URLs", async () => {
		const { path } = await makeRepository();
		git(
			path,
			"config",
			"--add",
			"remote.origin.url",
			"git@github.com:example/two.git",
		);
		expect(await resolveRepository(path)).toEqual({
			ok: false,
			reason: "ambiguous_remote",
		});
	});

	it("fails closed outside a repository", async () => {
		expect(await resolveRepository(await tempDir())).toEqual({
			ok: false,
			reason: "not_a_repository",
		});
	});
});

describe("commitExists", () => {
	it("finds a commit of the repository and nothing else", async () => {
		const { path, commit } = await makeRepository();
		expect(await commitExists(path, commit)).toBe(true);
		expect(await commitExists(path, "0".repeat(40))).toBe(false);
		expect(await commitExists(path, "--help")).toBe(false);
	});
});

describe("commitExists without a lazy fetch", () => {
	it("runs git cat-file with GIT_NO_LAZY_FETCH=1", async () => {
		const calls: Array<Record<string, string> | undefined> = [];
		await commitExists(
			"/repo",
			"a".repeat(40),
			async (_command, _args, options) => {
				calls.push(options?.env);
				return { code: 0, stdout: "", stderr: "" };
			},
		);
		expect(calls).toEqual([{ GIT_NO_LAZY_FETCH: "1" }]);
	});
});
