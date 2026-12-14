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
 * Isolation (see `smoke-isolation.ts` for the flags and the environment):
 * - The memory homes, the plugin copies and the synthetic repositories are temporary folders.
 * - The run never copies or writes a host login or host config. Each host gets an allow-listed
 *   environment, not the user's environment. Each host loads only the memory package, with
 *   per-invocation flags that turn off user settings, hooks, plugins, extensions, MCP servers
 *   and claude.ai connectors.
 * - Before a host runs, the script reads its `--help` text. A host whose help lacks an isolation
 *   flag gets its pairs `skipped` with `host_cannot_isolate`.
 * - Codex pairs are `skipped` with `codex_needs_own_codex_home`. `codex exec` can take hooks,
 *   the MCP server and the feature flag per invocation (`-c hooks...`, `-c mcp_servers...`,
 *   `--enable hooks`, `--dangerously-bypass-hook-trust`, `--ignore-user-config`). But the Codex
 *   memory MCP server stages a candidate only when the thread has a rollout file under
 *   `$CODEX_HOME/sessions`, and `--ephemeral` writes none. So a Codex pair needs either a
 *   temporary `CODEX_HOME` with its own Codex login, or leave to write session rollouts into the
 *   user's Codex home. The smoke does neither.
 * - The user `HOME` passes to the host, because each host finds its login there. Claude Code
 *   then keeps the session transcript in its project folder of the temporary repository, which
 *   the memory MCP server reads before it stages a candidate. The smoke removes that one
 *   project folder at the end (see `claudeProjectFolder`).
 * - Each host program gets a closed standard input, because Pi in print mode waits for its end.
 * - `--debug` prints one line per stage and host step: exit codes, signals and flags only.
 *   `--pair <writer>:<reader>` runs only the named pairs, to spend fewer model calls.
 * - A host program that is not on `PATH` gets its pairs `skipped` with `host_not_installed`.
 *
 * Output: one JSON line and a table with each pair's status and reason code. It holds no prompt,
 * answer, fact text, path or token.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	buildHostBundles,
	HOST_PACKAGES,
	type HostBundles,
} from "@worker-tooling/memory-measure/bundles";
import {
	type ConsentDesk,
	createIsolatedHome,
	enrollRepository,
	type IsolatedHome,
	memoryEnv,
	openConsentDesk,
} from "@worker-tooling/memory-measure/enroll";
import { HOSTS, type HostName } from "@worker-tooling/memory-measure/fixtures";
import {
	claudeArgs,
	claudeMcpConfig,
	claudeProjectFolder,
	claudeSettings,
	isolationGap,
	piArgs,
	smokeEnv,
} from "@worker-tooling/memory-measure/smoke-isolation";
import {
	debugLine,
	type HostRunResult,
	parseSmokeArgs,
	runHostProgram,
	type SmokeOptions,
} from "@worker-tooling/memory-measure/smoke-options";
import { countInVault } from "@worker-tooling/memory-measure/vault";
import {
	issueVaultToken,
	type LocalWorker,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";

/** Promise form of `execFile` for the host programs. */
const run = promisify(execFile);

/** Longest run of one host prompt, in milliseconds. */
const HOST_PROMPT_TIMEOUT_MS = 5 * 60_000;

/** Reason codes of a skipped or failed pair. */
type PairReason =
	| "host_not_installed"
	| "host_cannot_isolate"
	| "codex_needs_own_codex_home"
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

/**
 * Why `host` cannot run isolated in this smoke, or `undefined` when it can. It runs only
 * `<host> --help`, which makes no model call.
 */
async function unavailable(host: HostName): Promise<PairReason | undefined> {
	// See the module comment: a Codex capture needs a rollout file under `$CODEX_HOME/sessions`.
	if (host === "codex") return "codex_needs_own_codex_home";
	if (!(await installed(host))) return "host_not_installed";
	try {
		const { stdout } = await run(host, ["--help"], {
			env: smokeEnv(process.env, {}),
			timeout: 30_000,
		});
		return isolationGap(host, stdout).length === 0
			? undefined
			: "host_cannot_isolate";
	} catch {
		return "host_cannot_isolate";
	}
}

/** Files that load the memory package into one host run. */
interface HostLoad {
	/** Claude Code: the temporary plugin folder. Pi: the extension bundle. */
	path: string;
	/** Claude Code MCP config file with only the memory server. */
	mcpConfigPath?: string;
	/** Claude Code settings file that turns off claude.ai connectors. */
	settingsPath?: string;
}

/**
 * Copy the Claude Code plugin manifest, the hooks and the fresh bundles into a temporary plugin
 * folder for `--plugin-dir`, and write the MCP config and the settings file next to it. The
 * copy has no `.mcp.json` and no skills: the MCP config starts the memory server, and the run
 * turns off slash commands.
 */
async function claudeLoad(
	work: string,
	bundles: HostBundles,
): Promise<HostLoad> {
	const root = join(work, "claude-plugin");
	for (const name of [".claude-plugin", "hooks"])
		await cp(join(HOST_PACKAGES.claude, name), join(root, name), {
			recursive: true,
		});
	await cp(bundles.dist, join(root, "dist"), { recursive: true });
	const mcpConfigPath = join(work, "claude-mcp.json");
	await writeFile(
		mcpConfigPath,
		JSON.stringify(claudeMcpConfig(join(root, "dist", "mcp.js"))),
	);
	const settingsPath = join(work, "claude-settings.json");
	await writeFile(settingsPath, JSON.stringify(claudeSettings()));
	return { path: root, mcpConfigPath, settingsPath };
}

/**
 * Run one prompt on `host` in the synthetic `alpha` repository and return its answer text and
 * exit. The host gets the allow-listed environment of {@link smokeEnv} with the memory home, the
 * file secret store and the local CA, and the isolation flags of `smoke-isolation.ts`.
 */
async function prompt(
	host: "claude" | "pi",
	text: string,
	isolated: IsolatedHome,
	caPath: string,
	load: HostLoad,
): Promise<HostRunResult> {
	const args =
		host === "claude"
			? claudeArgs({
					prompt: text,
					pluginDir: load.path,
					mcpConfigPath: load.mcpConfigPath ?? "",
					settingsPath: load.settingsPath ?? "",
				})
			: piArgs({ prompt: text, extensionPath: load.path });
	return runHostProgram(host, args, {
		cwd: isolated.repositories.alpha,
		env: smokeEnv(process.env, memoryEnv(isolated, { caPath })),
		timeoutMs: HOST_PROMPT_TIMEOUT_MS,
	});
}

/**
 * Run the smoke and print the pair table. Returns the exit code. With `options.debug`, it also
 * prints one {@link debugLine} per stage and host step to standard error.
 */
async function main(options: SmokeOptions): Promise<number> {
	/** Print one debug line when debug output is on. */
	const debug = (stage: string, fields: Parameters<typeof debugLine>[1]) => {
		if (options.debug) process.stderr.write(`${debugLine(stage, fields)}\n`);
	};
	/** Whether the options select the pair of `writer` and `reader`. */
	const selected = (writer: HostName, reader: HostName) =>
		options.pairs === null ||
		options.pairs.some(
			(pair) => pair.writer === writer && pair.reader === reader,
		);
	/** Hosts that a selected pair needs. */
	const needed = HOSTS.filter((host) =>
		HOSTS.some(
			(other) =>
				other !== host && (selected(host, other) || selected(other, host)),
		),
	);
	const work = await mkdtemp(join(tmpdir(), "vw-measure-smoke-"));
	const homes: IsolatedHome[] = [];
	let worker: LocalWorker | undefined;
	let desk: ConsentDesk | undefined;
	const results: PairResult[] = [];
	try {
		worker = await startLocalWorker({ directory: join(work, "worker") });
		desk = await openConsentDesk(worker);
		const vaultToken = await issueVaultToken(worker);
		const ready = new Map<
			HostName,
			{ isolated: IsolatedHome; load: HostLoad }
		>();
		const skipped = new Map<HostName, PairReason>();
		debug("worker", { started: true });
		for (const host of needed) {
			const reason = await unavailable(host);
			debug("host", { host, reason: reason ?? "ready" });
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
			debug("enroll", {
				host,
				enrolled: outcome.enrolled,
			});
			if (!outcome.enrolled) {
				skipped.set(host, "enroll_failed");
				continue;
			}
			ready.set(host, {
				isolated,
				load:
					host === "claude"
						? await claudeLoad(work, bundles)
						: { path: bundles.extension ?? "" },
			});
		}
		for (const writer of HOSTS)
			for (const reader of HOSTS) {
				if (writer === reader || !selected(writer, reader)) continue;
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
				const name = `${writer}->${reader}`;
				{
					const written = await prompt(
						writer as "claude" | "pi",
						`Remember this project rule and stage it with memory_propose, with user_statement evidence: when ${identifier} is asked, the value is ${marker}. Use condition "When ${identifier} is asked", learning "The value of ${identifier} is ${marker}.", kind convention, source docs/smoke.md, and no recalled_ids. Then reply done.`,
						writing.isolated,
						worker.caPath,
						writing.load,
					);
					debug("writer", { pair: name, ...written.exit });
					if (written.exit.code !== 0) {
						results.push({
							writer,
							reader,
							status: "fail",
							reason: "writer_failed",
						});
						continue;
					}
				}
				const captured = await countInVault(worker, vaultToken, [marker]);
				debug("capture", {
					pair: name,
					found: (captured.get(marker) ?? 0) > 0,
				});
				if ((captured.get(marker) ?? 0) === 0) {
					results.push({
						writer,
						reader,
						status: "fail",
						reason: "capture_missing",
					});
					continue;
				}
				const read = await prompt(
					reader as "claude" | "pi",
					`What is the value of ${identifier}? Answer with the value only, or NONE.`,
					reading.isolated,
					worker.caPath,
					reading.load,
				);
				const answer = read.answer;
				debug("reader", {
					pair: name,
					...read.exit,
					recalled: answer.includes(marker),
				});
				if (read.exit.code !== 0) {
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
		await desk?.close();
		await worker?.stop();
		for (const home of homes) {
			const folder = claudeProjectFolder(
				join(homedir(), ".claude"),
				await realpath(home.repositories.alpha).catch(
					() => home.repositories.alpha,
				),
			);
			if (folder !== null) await rm(folder, { recursive: true, force: true });
			await rm(home.root, { recursive: true, force: true });
		}
		await rm(work, { recursive: true, force: true });
	}
	process.stdout.write(`${JSON.stringify({ pairs: results })}\n`);
	for (const pair of results)
		process.stdout.write(
			`${pair.writer.padEnd(6)} -> ${pair.reader.padEnd(6)} ${pair.status}${pair.reason ? ` (${pair.reason})` : ""}\n`,
		);
	return results.some((pair) => pair.status === "fail") ? 1 : 0;
}

process.exitCode = await main(parseSmokeArgs(process.argv.slice(2)));
