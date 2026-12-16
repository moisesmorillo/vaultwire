/**
 * Repository identity of a checkout. The common Git directory identifies the repository, so
 * linked worktrees share one binding and a separate clone does not. The raw `origin` URL is the
 * only remote that binds. Rewrite rules, `upstream` and other remotes never count.
 * @packageDocumentation
 */
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { type CommandRunner, runCommand } from "@memory-core/secrets";
import {
	type NormalizedGitRemote,
	normalizeGitRemote,
} from "@vaultwire/protocol";

/** Remote name that the adapter pins at enrollment. */
export const PINNED_REMOTE = "origin";

/**
 * Repository identity, or why automatic memory stays off for this checkout:
 * `not_a_repository`, `no_origin`, `ambiguous_remote` (several `origin` URLs) or
 * `remote_refused` (the URL does not normalize to an allowed host and repository).
 */
export type RepositoryResolution =
	| {
			ok: true;
			/** Real path of the common Git directory. */
			commonDir: string;
			/** Raw `origin` URL as Git config holds it, without rewrite rules. */
			rawRemote: string;
			/** Normalized identity of {@link rawRemote}. */
			remote: NormalizedGitRemote;
	  }
	| {
			ok: false;
			reason:
				| "not_a_repository"
				| "no_origin"
				| "ambiguous_remote"
				| "remote_refused";
	  };

/** Longest wait for one Git command, in milliseconds. A slow Git keeps memory off. */
const GIT_TIMEOUT_MS = 2_000;

/**
 * Real path of the common Git directory of `cwd`, from `git rev-parse --git-common-dir`.
 * Returns `null` outside a repository. It reads no remote, so a disconnect can find the
 * binding of a checkout whose `origin` changed or went away.
 */
export async function resolveCommonDir(
	cwd: string,
	run: CommandRunner = runCommand,
): Promise<string | null> {
	const common = await run("git", ["rev-parse", "--git-common-dir"], {
		cwd,
		timeoutMs: GIT_TIMEOUT_MS,
	});
	const raw = common.stdout.trim();
	if (common.code !== 0 || raw === "") return null;
	try {
		return await realpath(isAbsolute(raw) ? raw : resolve(cwd, raw));
	} catch {
		return null;
	}
}

/**
 * Resolve the repository of `cwd`. Runs `git rev-parse --git-common-dir` and
 * `git config --get-all remote.origin.url` together, because every prompt waits for both. The
 * config read applies no `insteadOf` rule.
 */
export async function resolveRepository(
	cwd: string,
	run: CommandRunner = runCommand,
): Promise<RepositoryResolution> {
	const [commonDir, urls] = await Promise.all([
		resolveCommonDir(cwd, run),
		run("git", ["config", "--get-all", `remote.${PINNED_REMOTE}.url`], {
			cwd,
			timeoutMs: GIT_TIMEOUT_MS,
		}),
	]);
	if (commonDir === null) return { ok: false, reason: "not_a_repository" };
	const values = urls.stdout.split("\n").filter((line) => line !== "");
	if (urls.code !== 0 || values.length === 0)
		return { ok: false, reason: "no_origin" };
	if (values.length > 1) return { ok: false, reason: "ambiguous_remote" };
	const rawRemote = values[0] ?? "";
	const normalized = normalizeGitRemote(rawRemote);
	if (!normalized.ok) return { ok: false, reason: "remote_refused" };
	return { ok: true, commonDir, rawRemote, remote: normalized.remote };
}

/**
 * Whether `sha` names a commit object of the repository of `cwd`. Accepts only a full
 * lowercase SHA-1 or SHA-256, so no value can act as a Git option or revision expression.
 * Sets `GIT_NO_LAZY_FETCH=1`, so a partial clone never fetches a missing object from its
 * promisor remote: a model-supplied SHA must not cause network traffic.
 */
export async function commitExists(
	cwd: string,
	sha: string,
	run: CommandRunner = runCommand,
): Promise<boolean> {
	if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) return false;
	const result = await run("git", ["cat-file", "-e", `${sha}^{commit}`], {
		cwd,
		timeoutMs: GIT_TIMEOUT_MS,
		env: { GIT_NO_LAZY_FETCH: "1" },
	});
	return result.code === 0;
}

/**
 * Whether the checkout at `cwd` has a changed or a new file that Git does not ignore. A failure or
 * a late answer counts as a change, so a caller that refuses on "no change" never refuses without
 * proof. It takes no lock in the repository.
 */
export async function hasChanges(
	cwd: string,
	run: CommandRunner = runCommand,
): Promise<boolean> {
	const result = await run(
		"git",
		["--no-optional-locks", "status", "--porcelain"],
		{ cwd, timeoutMs: GIT_TIMEOUT_MS },
	);
	return result.code !== 0 || result.stdout.trim() !== "";
}
