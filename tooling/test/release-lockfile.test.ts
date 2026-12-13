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
 * Environment for every fixture Git and Bun process. It hides the global and system Git
 * configuration. So no commit identity, signing key, or hook of the developer applies.
 */
const isolatedEnvironment = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};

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
 * @returns The fixture root and the bare remote path. The project has no package dependency, so
 * Bun needs no network.
 */
function createReleaseFixture(): { root: string; remote: string } {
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
	return { root, remote };
}

/**
 * Runs the workflow sync shell in a fresh shallow `main` checkout, as the runner does.
 *
 * @param releasePrs - The JSON text of the Release Please `prs` output.
 */
function runSync(
	fixture: { root: string; remote: string },
	releasePrs: string,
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
	});
}

/** Reads one file at the head of a remote branch. */
function remoteFile(remote: string, branch: string, path: string): string {
	return git(remote, "show", `refs/heads/${branch}:${path}`);
}

describe("release PR lockfile sync", () => {
	it("records the bumped workspace version on the release branch once", () => {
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

	it("retries a rejected push and stops with an error after three rejections", () => {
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
		expect(
			git(fixture.remote, "log", "--format=%s", `refs/heads/${releaseBranch}`)
				.split("\n")
				.filter((subject) => subject === syncSubject),
		).toHaveLength(1);

		const rejected = createReleaseFixture();
		writeFileSync(
			join(rejected.remote, "hooks/pre-receive"),
			"#!/bin/sh\nexit 1\n",
			{ mode: 0o755 },
		);
		const failed = runSync(rejected, prs);
		expect(failed.status).not.toBe(0);
		expect(failed.stdout).toContain(
			`::error::Could not sync bun.lock on ${releaseBranch}.`,
		);
	});

	it("warns and succeeds when the release branch is already gone", () => {
		const fixture = createReleaseFixture();
		git(fixture.remote, "update-ref", "-d", `refs/heads/${releaseBranch}`);

		const result = runSync(
			fixture,
			JSON.stringify([{ headBranchName: releaseBranch }]),
		);

		expect(result.status).toBe(0);
		expect(result.stdout).toContain(
			`::warning::Release branch ${releaseBranch}`,
		);
	});

	it("does nothing without release pull requests", () => {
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
	it("fails on a stale workspace version and passes once the lockfile is in step", () => {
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
