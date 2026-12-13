import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/** Release Please head branch name of the fixture component, in the format the action reports. */
const releaseBranch = "release-please--branches--main--components--fixture";

/** Commit subject that the sync job writes on a release branch. */
const syncSubject = "build: sync workspace versions in bun.lock";

/**
 * Environment for every fixture Git and Bun process. It removes each inherited `GIT_*` variable,
 * so a caller such as a Git hook cannot point the fixture at the real repository. It also hides the
 * global and system Git configuration, so no identity, signing key, or hook of the developer applies.
 */
const isolatedEnvironment = {
	...Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
	),
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};

/** Per-test limit in milliseconds. Each fixture test starts many Git and Bun processes, and slow CI runners exceed the 5 s default. */
const fixtureTimeout = 30_000;

/** Second release branch name, for the case with more than one release PR. */
const secondReleaseBranch =
	"release-please--branches--main--components--second";

/** Temporary fixture roots that `afterEach` removes. */
const fixtureRoots: string[] = [];

afterEach(() => {
	for (const root of fixtureRoots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

/** Reads one workflow file from the repository root for offline workflow checks. */
function workflowText(path: string): string {
	return readFileSync(
		new URL(`../../.github/workflows/${path}`, import.meta.url),
		"utf8",
	);
}

/** Extracts the release branch lockfile sync shell from the Release Please workflow. */
function syncShell(): string {
	const step = workflowText("release-please.yml").match(
		/- name: Sync bun\.lock on release PR branches\n\s+shell: bash\n\s+env:[\s\S]*?\n\s+run: \|\n((?:\s{10}.+\n|\s*\n)+)/,
	);
	if (!step) throw new Error("Lockfile sync shell block not found");
	return step[1].replace(/^ {10}/gm, "");
}

/** Extracts the one-line lockfile drift command from the Check workflow. */
function driftCommand(): string {
	const step = workflowText("check.yml").match(
		/- name: Check bun\.lock matches workspace manifests\n\s+run: ([^\n]+)/,
	);
	if (!step) throw new Error("Lockfile drift step not found");
	return step[1];
}

/**
 * Runs a command in a fixture directory with the isolated environment.
 *
 * @returns The exit status and both output streams. It never throws on a non-zero exit.
 */
function run(
	cwd: string,
	command: string,
	args: string[],
	env: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		env: { ...isolatedEnvironment, ...env },
	});
	return {
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
	};
}

/**
 * Runs a fixture Git command with a fixed identity.
 *
 * @throws Error with Git's stderr when the command fails.
 */
function git(cwd: string, ...args: string[]): string {
	const result = run(cwd, "git", [
		"-c",
		"user.name=fixture",
		"-c",
		"user.email=fixture@example.invalid",
		...args,
	]);
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout.trim();
}

/** Writes the fixture component manifest at one version. */
function writeComponent(root: string, version: string): void {
	writeFileSync(
		join(root, "apps/fixture/package.json"),
		`${JSON.stringify({ name: "@fixture/component", version }, null, "\t")}\n`,
	);
}

/**
 * Creates a bare remote with a one-workspace Bun project. Its `main` holds version 1.0.0 and a
 * matching lockfile. Its release branch bumps the manifest to 1.1.0 and keeps the old lockfile,
 * as Release Please does.
 *
 * @returns The fixture root, the bare remote path, and the seed clone on the release branch. The project has no package dependency, so
 * Bun needs no network.
 */
function createReleaseFixture(): {
	root: string;
	remote: string;
	seed: string;
} {
	const root = mkdtempSync(join(tmpdir(), "release-lockfile-"));
	fixtureRoots.push(root);
	const remote = join(root, "remote.git");
	const seed = join(root, "seed");
	git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
	git(root, "clone", "--quiet", remote, seed);
	mkdirSync(join(seed, "apps/fixture"), { recursive: true });
	writeFileSync(
		join(seed, "package.json"),
		`${JSON.stringify({ name: "fixture", private: true, workspaces: ["apps/*"] }, null, "\t")}\n`,
	);
	writeComponent(seed, "1.0.0");
	const install = run(seed, "bun", ["install", "--lockfile-only"]);
	if (install.status !== 0) throw new Error(install.stderr);
	git(seed, "add", ".");
	git(seed, "commit", "--quiet", "-m", "chore: seed fixture");
	git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
	git(seed, "switch", "--quiet", "-c", releaseBranch);
	writeComponent(seed, "1.1.0");
	git(seed, "commit", "--quiet", "-am", "chore(main): release fixture 1.1.0");
	git(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${releaseBranch}`);
	return { root, remote, seed };
}

/**
 * Runs the workflow sync shell in a fresh shallow `main` checkout, as the runner does.
 *
 * @param releasePrs - The JSON text of the Release Please `prs` output.
 * @param binDirectory - Optional directory put first on `PATH`, for a `bun` wrapper.
 */
function runSync(
	fixture: { root: string; remote: string },
	releasePrs: string,
	binDirectory?: string,
): { status: number | null; stdout: string; stderr: string } {
	const checkout = mkdtempSync(join(fixture.root, "runner-"));
	git(
		fixture.root,
		"clone",
		"--quiet",
		"--depth=1",
		"--branch=main",
		`file://${fixture.remote}`,
		checkout,
	);
	return run(checkout, "bash", ["-c", syncShell()], {
		RELEASE_PRS: releasePrs,
		...(binDirectory
			? { PATH: `${binDirectory}:${process.env.PATH ?? ""}` }
			: {}),
	});
}

/**
 * Writes a `bun` wrapper that runs one shell action on its first call, then runs the real Bun.
 * The sync shell calls Bun between its fetch and its push, so the action simulates a concurrent
 * change of the remote branch in that window.
 *
 * @returns The directory that holds the wrapper.
 */
function bunWrapper(root: string, firstCallAction: string): string {
	const realBun = run(root, "sh", ["-c", "command -v bun"]).stdout.trim();
	const directory = mkdtempSync(join(root, "bin-"));
	const marker = join(directory, "called");
	writeFileSync(
		join(directory, "bun"),
		`#!/bin/sh\nif [ ! -e '${marker}' ]; then touch '${marker}'; ${firstCallAction}; fi\nexec '${realBun}' "$@"\n`,
		{ mode: 0o755 },
	);
	return directory;
}

/** Counts the lockfile sync commits on one remote branch. */
function syncCommitCount(remote: string, branch: string): number {
	return git(remote, "log", "--format=%s", `refs/heads/${branch}`)
		.split("\n")
		.filter((subject) => subject === syncSubject).length;
}

/** Reads one file at the head of a remote branch. */
function remoteFile(remote: string, branch: string, path: string): string {
	return git(remote, "show", `refs/heads/${branch}:${path}`);
}

describe("release PR lockfile sync", () => {
	it("records the bumped workspace version on the release branch once", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		const prs = JSON.stringify([{ headBranchName: releaseBranch }]);

		expect(remoteFile(fixture.remote, releaseBranch, "bun.lock")).toContain(
			'"version": "1.0.0"',
		);
		const first = runSync(fixture, prs);
		expect(first.stderr).not.toContain("::error::");
		expect(first.status).toBe(0);

		const lockfile = remoteFile(fixture.remote, releaseBranch, "bun.lock");
		expect(lockfile).toContain('"version": "1.1.0"');
		expect(lockfile).not.toContain('"version": "1.0.0"');
		expect(
			git(
				fixture.remote,
				"log",
				"-1",
				"--format=%an <%ae>|%s",
				`refs/heads/${releaseBranch}`,
			),
		).toBe(
			`github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>|${syncSubject}`,
		);
		const head = git(
			fixture.remote,
			"rev-parse",
			`refs/heads/${releaseBranch}`,
		);

		const second = runSync(fixture, prs);
		expect(second.status).toBe(0);
		expect(
			git(fixture.remote, "rev-parse", `refs/heads/${releaseBranch}`),
		).toBe(head);
	});

	it("retries a rejected push and stops with an error after three rejections", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		const prs = JSON.stringify([{ headBranchName: releaseBranch }]);
		const counter = join(fixture.root, "rejections");
		const hook = join(fixture.remote, "hooks/pre-receive");
		writeFileSync(counter, "1\n");
		writeFileSync(
			hook,
			`#!/bin/sh\nleft="$(cat '${counter}')"\nif [ "$left" -gt 0 ]; then echo $((left - 1)) > '${counter}'; exit 1; fi\n`,
			{ mode: 0o755 },
		);

		const retried = runSync(fixture, prs);
		expect(retried.status).toBe(0);
		expect(retried.stdout).toContain("failed on attempt 1");
		expect(remoteFile(fixture.remote, releaseBranch, "bun.lock")).toContain(
			'"version": "1.1.0"',
		);
		expect(syncCommitCount(fixture.remote, releaseBranch)).toBe(1);

		const rejected = createReleaseFixture();
		writeFileSync(
			join(rejected.remote, "hooks/pre-receive"),
			"#!/bin/sh\nexit 1\n",
			{ mode: 0o755 },
		);
		const failed = runSync(rejected, prs);
		expect(failed.status).not.toBe(0);
		expect(failed.stdout).toContain("failed on attempt 3");
		expect(failed.stdout).toContain(
			`::error::Could not sync bun.lock on ${releaseBranch}.`,
		);
	});

	it("warns and succeeds when the release branch is already gone", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		git(fixture.remote, "update-ref", "-d", `refs/heads/${releaseBranch}`);

		const result = runSync(
			fixture,
			JSON.stringify([{ headBranchName: releaseBranch }]),
		);

		expect(result.status).toBe(0);
		expect(result.stderr).not.toContain("shallow update not allowed");
		expect(result.stdout).toContain(
			`::warning::Release branch ${releaseBranch}`,
		);
	});

	it("syncs every release branch in the output", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		git(fixture.seed, "switch", "--quiet", "--detach", "origin/main");
		writeComponent(fixture.seed, "2.0.0");
		git(
			fixture.seed,
			"commit",
			"--quiet",
			"-am",
			"chore(main): release second",
		);
		git(
			fixture.seed,
			"push",
			"--quiet",
			"origin",
			`HEAD:refs/heads/${secondReleaseBranch}`,
		);

		const result = runSync(
			fixture,
			JSON.stringify([
				{ headBranchName: releaseBranch },
				{ headBranchName: secondReleaseBranch },
			]),
		);

		expect(result.status).toBe(0);
		expect(remoteFile(fixture.remote, releaseBranch, "bun.lock")).toContain(
			'"version": "1.1.0"',
		);
		expect(
			remoteFile(fixture.remote, secondReleaseBranch, "bun.lock"),
		).toContain('"version": "2.0.0"');
	});

	it("retries on the newer head when the branch moves before the push", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		writeFileSync(join(fixture.seed, "NOTES.md"), "release notes\n");
		git(fixture.seed, "add", "NOTES.md");
		git(fixture.seed, "commit", "--quiet", "-m", "chore: move release branch");
		git(fixture.seed, "push", "--quiet", "origin", "HEAD:refs/fixture/moved");
		const moved = git(fixture.seed, "rev-parse", "HEAD");
		const bin = bunWrapper(
			fixture.root,
			`git --git-dir='${fixture.remote}' update-ref refs/heads/${releaseBranch} ${moved}`,
		);

		const result = runSync(
			fixture,
			JSON.stringify([{ headBranchName: releaseBranch }]),
			bin,
		);

		expect(result.status).toBe(0);
		expect(result.stdout).toContain("failed on attempt 1");
		expect(
			git(fixture.remote, "rev-parse", `refs/heads/${releaseBranch}~1`),
		).toBe(moved);
		expect(remoteFile(fixture.remote, releaseBranch, "bun.lock")).toContain(
			'"version": "1.1.0"',
		);
		expect(syncCommitCount(fixture.remote, releaseBranch)).toBe(1);
	});

	it("does not recreate a branch deleted before the push", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		const bin = bunWrapper(
			fixture.root,
			// GitHub keeps refs/pull/N/head after a merge deletes the branch, so the old head stays reachable.
			`git --git-dir='${fixture.remote}' update-ref refs/pull/1/head refs/heads/${releaseBranch} && git --git-dir='${fixture.remote}' update-ref -d refs/heads/${releaseBranch}`,
		);

		const result = runSync(
			fixture,
			JSON.stringify([{ headBranchName: releaseBranch }]),
			bin,
		);

		expect(result.status).toBe(0);
		expect(result.stderr).not.toContain("shallow update not allowed");
		expect(result.stdout).toContain(
			`::warning::Release branch ${releaseBranch}`,
		);
		expect(
			run(fixture.remote, "git", [
				"show-ref",
				"--verify",
				"--quiet",
				`refs/heads/${releaseBranch}`,
			]).status,
		).not.toBe(0);
	});

	it("does nothing without release pull requests", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		const head = git(
			fixture.remote,
			"rev-parse",
			`refs/heads/${releaseBranch}`,
		);

		expect(runSync(fixture, "[]").status).toBe(0);
		expect(
			git(fixture.remote, "rev-parse", `refs/heads/${releaseBranch}`),
		).toBe(head);
	});

	it("runs Bun without lifecycle scripts in the job that holds a write token", () => {
		const workflow = workflowText("release-please.yml");
		const job = workflow.slice(
			workflow.indexOf("\n  sync-release-lockfile:\n"),
		);

		expect(syncShell()).toContain(
			"bun install --lockfile-only --ignore-scripts",
		);
		expect(syncShell()).not.toMatch(
			/bun install(?! --lockfile-only --ignore-scripts)/,
		);
		expect(job).toContain("needs: release-please");
		expect(job).toContain("contents: write");
		expect(job).toContain("persist-credentials: true");
		expect(workflow.split("persist-credentials: true")).toHaveLength(2);
		expect(job).toMatch(
			/RELEASE_PRS: \$\{\{ needs\.release-please\.outputs\.pull-requests \}\}/,
		);
	});
});

describe("lockfile drift check", () => {
	it("fails on a stale workspace version and passes once the lockfile is in step", {
		timeout: fixtureTimeout,
	}, () => {
		const fixture = createReleaseFixture();
		const checkout = join(fixture.root, "checkout");
		git(
			fixture.root,
			"clone",
			"--quiet",
			"--branch",
			releaseBranch,
			fixture.remote,
			checkout,
		);

		const drift = run(checkout, "bash", ["-c", driftCommand()]);
		expect(drift.status).not.toBe(0);
		expect(drift.stdout).toContain('+      "version": "1.1.0"');

		git(checkout, "commit", "--quiet", "-am", syncSubject);
		expect(run(checkout, "bash", ["-c", driftCommand()]).status).toBe(0);
	});

	it("runs after the frozen install in the Check workflow", () => {
		const workflow = workflowText("check.yml");
		const frozen = workflow.indexOf("bun install --frozen-lockfile");
		const drift = workflow.indexOf(
			"- name: Check bun.lock matches workspace manifests",
		);

		expect(frozen).toBeGreaterThanOrEqual(0);
		expect(drift).toBeGreaterThan(frozen);
		expect(driftCommand()).toBe(
			"bun install --lockfile-only --ignore-scripts && git diff --exit-code -- bun.lock",
		);
	});
});
