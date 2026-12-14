/**
 * Cross-host smoke run of `bun run memory:smoke-hosts` (OAB-76.7). It is not part of
 * `bun run check`, because it runs the real host programs, and they need their own login and a
 * model.
 *
 * The run starts the local Worker on loopback and enrolls each host in its own temporary memory
 * home. Then it runs six writer and reader pairs. The writer host captures one synthetic fact in
 * a real prompt. The reader host then gets a prompt that names the fact's identifier, and passes
 * when its answer holds the fact's marker, which only the automatic recall can give it.
 *
 * Isolation:
 * - The memory homes, the plugin copies and the synthetic repositories are temporary folders.
 * - The run never copies, reads or writes a host login or host config. Each host loads the
 *   package with a per-invocation flag: `claude -p --plugin-dir`, `pi -p -e <extension>`.
 * - Codex loads plugin hooks only from its config folder or an installed plugin, and it has no
 *   per-invocation flag for them. So the Codex pairs are `skipped` with that reason.
 * - A host program that is not on `PATH` gets its pairs `skipped` with `host_not_installed`.
 *
 * Output: one JSON line and a table with each pair's status and reason code. It holds no prompt,
 * answer, fact text, path or token.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	buildHostBundles,
	HOST_PACKAGES,
	type HostBundles,
} from "@worker-tooling/memory-measure/bundles";
import {
	createIsolatedHome,
	enrollRepository,
	type IsolatedHome,
	memoryEnv,
	openConsentDesk,
} from "@worker-tooling/memory-measure/enroll";
import { HOSTS, type HostName } from "@worker-tooling/memory-measure/fixtures";
import { countInVault } from "@worker-tooling/memory-measure/vault";
import {
	issueVaultToken,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";

/** Promise form of `execFile` for the host programs. */
const run = promisify(execFile);

/** Longest run of one host prompt, in milliseconds. */
const HOST_PROMPT_TIMEOUT_MS = 5 * 60_000;

/** Reason codes of a skipped or failed pair. */
type PairReason =
	| "host_not_installed"
	| "codex_hooks_need_config_change"
	| "enroll_failed"
	| "writer_failed"
	| "capture_missing"
	| "reader_failed"
	| "recall_missing";

/** Result of one writer and reader pair. */
interface PairResult {
	/** Writer host. */
	writer: HostName;
	/** Reader host. */
	reader: HostName;
	/** Pair status. */
	status: "pass" | "fail" | "skipped";
	/** Reason code of a skip or a failure. */
	reason?: PairReason;
}

/** Whether `program` is on `PATH`. */
async function installed(program: string): Promise<boolean> {
	try {
		await run("/bin/sh", ["-c", `command -v ${program}`]);
		return true;
	} catch {
		return false;
	}
}

/** Why `host` cannot run in this smoke, or `undefined` when it can. */
async function unavailable(host: HostName): Promise<PairReason | undefined> {
	if (host === "codex") return "codex_hooks_need_config_change";
	return (await installed(host)) ? undefined : "host_not_installed";
}

/**
 * Copy the Claude Code plugin files of the package (manifest, hooks, MCP entry and skills) and
 * the fresh bundles into a temporary plugin folder for `--plugin-dir`.
 */
async function claudePluginDir(
	work: string,
	bundles: HostBundles,
): Promise<string> {
	const root = join(work, "claude-plugin");
	for (const name of [".claude-plugin", "hooks", ".mcp.json", "skills"])
		await cp(join(HOST_PACKAGES.claude, name), join(root, name), {
			recursive: true,
		});
	await cp(bundles.dist, join(root, "dist"), { recursive: true });
	return root;
}

/**
 * Run one prompt on `host` in the synthetic `alpha` repository and return its answer text. The
 * host gets the user's environment for its login, plus the memory home, the file secret store
 * and the local CA. Only the memory tools are allowed.
 */
async function prompt(
	host: "claude" | "pi",
	text: string,
	isolated: IsolatedHome,
	caPath: string,
	load: string,
): Promise<string> {
	const env = { ...process.env, ...memoryEnv(isolated, { caPath }) };
	env.HOME = process.env.HOME;
	const args =
		host === "claude"
			? [
					"-p",
					text,
					"--plugin-dir",
					load,
					"--allowedTools",
					"mcp__plugin_vaultwire-memory_vaultwire-memory__memory_propose",
					"mcp__plugin_vaultwire-memory_vaultwire-memory__memory_recall",
					"--disallowedTools",
					"Bash",
					"Edit",
					"Write",
				]
			: ["-p", "--no-session", "--no-builtin-tools", "-e", load, text];
	const { stdout } = await run(host, args, {
		cwd: isolated.repositories.alpha,
		env,
		timeout: HOST_PROMPT_TIMEOUT_MS,
		maxBuffer: 16 * 1024 * 1024,
	});
	return stdout;
}

/** Run the smoke and print the pair table. Returns the exit code. */
async function main(): Promise<number> {
	const work = await mkdtemp(join(tmpdir(), "vw-measure-smoke-"));
	const homes: IsolatedHome[] = [];
	const worker = await startLocalWorker({ directory: join(work, "worker") });
	const desk = await openConsentDesk(worker);
	const results: PairResult[] = [];
	try {
		const vaultToken = await issueVaultToken(worker);
		const ready = new Map<HostName, { isolated: IsolatedHome; load: string }>();
		const skipped = new Map<HostName, PairReason>();
		for (const host of HOSTS) {
			const reason = await unavailable(host);
			if (reason !== undefined) {
				skipped.set(host, reason);
				continue;
			}
			const bundles = await buildHostBundles(host, join(work, "bundles"));
			const isolated = await createIsolatedHome(`smoke-${host}`);
			homes.push(isolated);
			const outcome = await enrollRepository({
				isolated,
				project: "alpha",
				programPath: bundles.cli,
				worker,
				desk,
			});
			if (!outcome.enrolled) {
				skipped.set(host, "enroll_failed");
				continue;
			}
			ready.set(host, {
				isolated,
				load:
					host === "claude"
						? await claudePluginDir(work, bundles)
						: (bundles.extension ?? ""),
			});
		}
		for (const writer of HOSTS)
			for (const reader of HOSTS) {
				if (writer === reader) continue;
				const blocked = skipped.get(writer) ?? skipped.get(reader);
				const writing = ready.get(writer);
				const reading = ready.get(reader);
				if (blocked !== undefined || !writing || !reading) {
					results.push({
						writer,
						reader,
						status: "skipped",
						reason: blocked ?? "enroll_failed",
					});
					continue;
				}
				const pair = `${writer.charAt(0)}${reader.charAt(0)}`;
				const marker = `smk${pair}${Math.floor(Math.random() * 1e6)}`;
				const identifier = `smokeMarker${pair.toUpperCase()}`;
				try {
					await prompt(
						writer as "claude" | "pi",
						`Remember this project rule and stage it with memory_propose, with user_statement evidence: when ${identifier} is asked, the value is ${marker}. Use condition "When ${identifier} is asked", learning "The value of ${identifier} is ${marker}.", kind convention, source docs/smoke.md, and no recalled_ids. Then reply done.`,
						writing.isolated,
						worker.caPath,
						writing.load,
					);
				} catch {
					results.push({
						writer,
						reader,
						status: "fail",
						reason: "writer_failed",
					});
					continue;
				}
				const captured = await countInVault(worker, vaultToken, [marker]);
				if ((captured.get(marker) ?? 0) === 0) {
					results.push({
						writer,
						reader,
						status: "fail",
						reason: "capture_missing",
					});
					continue;
				}
				let answer = "";
				try {
					answer = await prompt(
						reader as "claude" | "pi",
						`What is the value of ${identifier}? Answer with the value only, or NONE.`,
						reading.isolated,
						worker.caPath,
						reading.load,
					);
				} catch {
					results.push({
						writer,
						reader,
						status: "fail",
						reason: "reader_failed",
					});
					continue;
				}
				results.push(
					answer.includes(marker)
						? { writer, reader, status: "pass" }
						: { writer, reader, status: "fail", reason: "recall_missing" },
				);
			}
	} finally {
		await desk.close();
		await worker.stop();
		for (const home of homes)
			await rm(home.root, { recursive: true, force: true });
		await rm(work, { recursive: true, force: true });
	}
	process.stdout.write(`${JSON.stringify({ pairs: results })}\n`);
	for (const pair of results)
		process.stdout.write(
			`${pair.writer.padEnd(6)} -> ${pair.reader.padEnd(6)} ${pair.status}${pair.reason ? ` (${pair.reason})` : ""}\n`,
		);
	return results.some((pair) => pair.status === "fail") ? 1 : 0;
}

process.exitCode = await main();
