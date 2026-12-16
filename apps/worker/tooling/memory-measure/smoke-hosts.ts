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
 * - Codex runs `codex exec` with the memory hooks and MCP server as `-c` overrides, no user
 *   `config.toml` and no stored hook trust (see `codexArgs`). The Codex memory MCP server stages
 *   a candidate only for a thread with a rollout file, so each run writes one rollout under
 *   `~/.codex/sessions`. The smoke deletes the rollouts of its own threads only (see
 *   `smoke-cleanup.ts`). Codex still runs the hooks of the user `hooks.json`.
 * - The user `HOME` passes to the host, because each host finds its login there. Claude Code
 *   then keeps the session transcript in its project folder of the temporary repository, which
 *   the memory MCP server reads before it stages a candidate. The smoke removes that one
 *   project folder at the end (see `claudeProjectFolder`).
 * - Every cleanup step runs in the `finally` block and on `SIGINT` or `SIGTERM`, and checks
 *   that its target is gone. A leftover fails the run with its count.
 * - Each host program gets a closed standard input, because Pi in print mode waits for its end.
 * - `--debug` prints one line per stage and host step: exit codes, signals and flags only.
 *   `--pair <writer>:<reader>` runs only the named pairs, to spend fewer model calls.
 * - `--natural` runs the natural sessions and no pair (see `smoke-natural.ts`). The host then
 *   has its file and shell tools in the synthetic repository. Each run gets a new Worker and a
 *   new memory home, so no run sees a memory or a file change of another one. `--events <folder>`
 *   keeps the raw host events there, which hold the prompt and the text of the model.
 * - A host program that is not on `PATH` gets its pairs `skipped` with `host_not_installed`.
 *
 * Output: one JSON line and a table with each pair's status and reason code. It holds no prompt,
 * answer, fact text, path or token.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import {
	cp,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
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
	SYNTHETIC_REMOTES,
} from "@worker-tooling/memory-measure/enroll";
import { HOSTS, type HostName } from "@worker-tooling/memory-measure/fixtures";
import {
	CleanupStack,
	codexThreadIds,
	installSignalCleanup,
	listFiles,
	removeVerified,
	selectRunRollouts,
	sessionMetaThread,
} from "@worker-tooling/memory-measure/smoke-cleanup";
import {
	CLAUDE_MEMORY_SERVER,
	claudeArgs,
	claudeMcpConfig,
	claudeProjectFolder,
	claudeSettings,
	codexAnswer,
	codexArgs,
	isolationGap,
	piArgs,
	smokeEnv,
} from "@worker-tooling/memory-measure/smoke-isolation";
import {
	commitNaturalProject,
	NATURAL_SCENARIOS,
	type NaturalResult,
	type NaturalScenario,
	naturalStatus,
	naturalSummary,
	proposeCalls,
	savedEntries,
	writeNaturalProject,
} from "@worker-tooling/memory-measure/smoke-natural";
import {
	debugLine,
	type HostRunResult,
	pairFact,
	parseSmokeArgs,
	runHostProgram,
	type SmokeOptions,
	stopHostPrograms,
} from "@worker-tooling/memory-measure/smoke-options";
import { waitForStaged } from "@worker-tooling/memory-measure/staged";
import {
	countInVault,
	seedProject,
	vaultTexts,
} from "@worker-tooling/memory-measure/vault";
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
	if (!(await installed(host))) return "host_not_installed";
	try {
		const { stdout } = await run(
			host,
			host === "codex" ? ["exec", "--help"] : ["--help"],
			{
				env: smokeEnv(process.env, {}),
				timeout: 30_000,
			},
		);
		return isolationGap(host, stdout).length === 0
			? undefined
			: "host_cannot_isolate";
	} catch {
		return "host_cannot_isolate";
	}
}

/** Files that load the memory package into one host run. */
interface HostLoad {
	/** Claude Code: the temporary plugin folder. Pi: the extension bundle. Codex: the bundles. */
	path: string;
	/** Claude Code MCP config file with only the memory server. */
	mcpConfigPath?: string;
	/** Pi skill folder of a natural session. Claude Code has the skill in its plugin folder. */
	skillPath?: string;
	/** Claude Code settings file that turns off claude.ai connectors. */
	settingsPath?: string;
}

/**
 * Copy the Claude Code plugin manifest, the hooks and the fresh bundles into a temporary plugin
 * folder for `--plugin-dir`, and write the MCP config and the settings file next to it. The
 * copy has no `.mcp.json`, because the MCP config starts the memory server. It has the skills of
 * the package only with `skills`, because a pair run turns off slash commands.
 */
async function claudeLoad(
	work: string,
	bundles: HostBundles,
	skills: boolean,
): Promise<HostLoad> {
	const root = join(work, "claude-plugin");
	for (const name of [".claude-plugin", "hooks", ...(skills ? ["skills"] : [])])
		await cp(join(HOST_PACKAGES.claude, name), join(root, name), {
			recursive: true,
		});
	// The server comes from the MCP config and not from the plugin, so it has another name.
	const hooksPath = join(root, "hooks", "hooks.json");
	await writeFile(
		hooksPath,
		(await readFile(hooksPath, "utf8")).replaceAll(
			`plugin:vaultwire-memory:${CLAUDE_MEMORY_SERVER}`,
			CLAUDE_MEMORY_SERVER,
		),
	);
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

/** One enrolled host: its memory home and the files that load the memory package. */
interface ReadyHost {
	/** Temporary memory home and repositories. */
	isolated: IsolatedHome;
	/** Files that load the memory package. */
	load: HostLoad;
}

/** Codex home of the user, where Codex writes the rollout files of the smoke threads. */
const CODEX_SESSIONS = join(
	process.env.CODEX_HOME || join(homedir(), ".codex"),
	"sessions",
);

/**
 * Add the cleanup step of one Codex run to `cleanup`, before the run starts. The step lists the
 * Codex sessions folder again, and selects the new rollouts of the threads in `threadIds` (filled
 * after the run) or of a new session in the smoke repository. It deletes each thread with
 * `codex delete --force`, then removes any selected file that is still there, and checks that
 * every selected file is gone.
 */
async function addCodexCleanup(
	cleanup: CleanupStack,
	repository: string,
	threadIds: string[],
	debug: (stage: string, fields: Parameters<typeof debugLine>[1]) => void,
): Promise<void> {
	const before = await listFiles(CODEX_SESSIONS);
	cleanup.add("codex rollout", async () => {
		const after = await listFiles(CODEX_SESSIONS);
		const known = new Set(before);
		const ids = new Set(threadIds);
		for (const path of after.filter((item) => !known.has(item))) {
			const firstLine =
				(await readFile(path, "utf8").catch(() => "")).split("\n")[0] ?? "";
			const id = sessionMetaThread(firstLine, repository);
			if (id !== null) ids.add(id);
		}
		const files = selectRunRollouts({ before, after, threadIds: [...ids] });
		for (const id of ids)
			await runHostProgram("codex", ["delete", "--force", id], {
				cwd: tmpdir(),
				env: smokeEnv(process.env, {}),
				timeoutMs: 60_000,
			});
		let gone = 0;
		for (const file of files) if (await removeVerified(file)) gone += 1;
		debug("cleanup", {
			target: "codex_rollouts",
			threads: ids.size,
			created: files.length,
			removed: gone,
		});
		return gone === files.length;
	});
}

/**
 * Run one prompt on `host` in the synthetic `alpha` repository and return its answer text and
 * exit. The host gets the allow-listed environment of {@link smokeEnv} with the memory home, the
 * file secret store and the local CA, and the isolation flags of `smoke-isolation.ts`. A Codex
 * run first adds its rollout cleanup to `cleanup`. With `work`, the host also gets its file and
 * shell tools, and the output is its JSON events.
 */
async function prompt(
	host: HostName,
	text: string,
	isolated: IsolatedHome,
	caPath: string,
	load: HostLoad,
	cleanup: CleanupStack,
	debug: (stage: string, fields: Parameters<typeof debugLine>[1]) => void,
	work = false,
): Promise<HostRunResult> {
	const memory = memoryEnv(isolated, { caPath });
	const env = smokeEnv(process.env, memory);
	const cwd = isolated.repositories.alpha;
	if (host === "codex") {
		const threadIds: string[] = [];
		await addCodexCleanup(cleanup, await realpath(cwd), threadIds, debug);
		const result = await runHostProgram(
			"codex",
			codexArgs({
				prompt: text,
				hookPath: join(load.path, "hook.js"),
				mcpPath: join(load.path, "mcp.js"),
				mcpEnv: env,
				work,
			}),
			{ cwd, env, timeoutMs: HOST_PROMPT_TIMEOUT_MS },
		);
		threadIds.push(...codexThreadIds(result.output));
		return { ...result, answer: codexAnswer(result.answer) };
	}
	const args =
		host === "claude"
			? claudeArgs({
					prompt: text,
					pluginDir: load.path,
					mcpConfigPath: load.mcpConfigPath ?? "",
					settingsPath: load.settingsPath ?? "",
					work,
				})
			: piArgs({
					prompt: text,
					extensionPath: load.path,
					work,
					...(load.skillPath ? { workSkill: load.skillPath } : {}),
				});
	return runHostProgram(host, args, {
		cwd,
		env,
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
		options.natural
			? (options.hosts ?? HOSTS).includes(host)
			: HOSTS.some(
					(other) =>
						other !== host && (selected(host, other) || selected(other, host)),
				),
	);
	const work = await mkdtemp(join(tmpdir(), "vw-measure-smoke-"));
	const cleanup = new CleanupStack();
	cleanup.add("work folder", () => removeVerified(work));
	let cleaned: Awaited<ReturnType<CleanupStack["run"]>>;
	let worker: LocalWorker | undefined;
	let desk: ConsentDesk | undefined;
	// Stop the host programs, then the consent desk and the Worker, before the cleanup steps.
	const claimSignals = installSignalCleanup(
		cleanup,
		process,
		(code) => process.exit(code),
		async () => {
			await stopHostPrograms();
			await desk?.close();
			await worker?.stop();
		},
	);
	const results: PairResult[] = [];
	const natural: NaturalResult[] = [];
	const ready = new Map<HostName, ReadyHost>();
	const skipped = new Map<HostName, PairReason>();
	const loads = new Map<HostName, { load: HostLoad; cli: string }>();
	let workers = 0;
	/** Start one Worker with an empty vault, after the stop of the one before. */
	const startWorker = async () => {
		await desk?.close();
		desk = undefined;
		await worker?.stop();
		worker = undefined;
		workers += 1;
		worker = await startLocalWorker({
			directory: join(work, `worker-${workers}`),
		});
		// Miniflare exits in its own signal listener. The cleanup stops the Worker itself.
		claimSignals();
		desk = await openConsentDesk(worker);
		debug("worker", { started: true });
		return { worker, desk, vaultToken: await issueVaultToken(worker) };
	};
	/** Build the files that load the memory package into `host`, one time. */
	const loadOf = async (host: HostName) => {
		const known = loads.get(host);
		if (known) return known;
		const bundles = await buildHostBundles(host, join(work, "bundles"));
		const load: HostLoad =
			host === "claude"
				? await claudeLoad(work, bundles, options.natural && options.skill)
				: host === "codex"
					? { path: bundles.dist }
					: {
							path: bundles.extension ?? "",
							...(options.natural && options.skill
								? { skillPath: join(HOST_PACKAGES.pi, "skills") }
								: {}),
						};
		const loaded = { load, cli: bundles.cli };
		loads.set(host, loaded);
		return loaded;
	};
	/** Enroll `host` in a new memory home. Returns `undefined` when the enrollment fails. */
	const enrollHost = async (
		host: HostName,
		stage: { worker: LocalWorker; desk: ConsentDesk },
	): Promise<ReadyHost | undefined> => {
		const { load, cli } = await loadOf(host);
		const isolated = await createIsolatedHome(`smoke-${host}`);
		cleanup.add("memory home", () => removeVerified(isolated.root));
		if (host === "claude") {
			const folder = claudeProjectFolder(
				join(homedir(), ".claude"),
				await realpath(isolated.repositories.alpha),
			);
			if (folder !== null)
				cleanup.add("claude project folder", async () => {
					const existed = await realpath(folder).then(
						() => true,
						() => false,
					);
					const gone = await removeVerified(folder);
					debug("cleanup", {
						target: "claude_project_folder",
						created: existed,
						removed: existed && gone,
					});
					return gone;
				});
		}
		const { enrolled } = await enrollRepository({
			isolated,
			project: "alpha",
			programPath: cli,
			worker: stage.worker,
			desk: stage.desk,
		});
		debug("enroll", { host, enrolled });
		return enrolled ? { isolated, load } : undefined;
	};
	/** Enroll the hosts of the selected pairs on one Worker and run each pair. */
	const runPairs = async (stage: {
		worker: LocalWorker;
		desk: ConsentDesk;
		vaultToken: string;
	}): Promise<void> => {
		for (const host of needed) {
			if (skipped.has(host)) continue;
			const loaded = await enrollHost(host, stage);
			if (loaded) ready.set(host, loaded);
			else skipped.set(host, "enroll_failed");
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
				const { identifier, marker } = pairFact(writer, reader, Math.random());
				const name = `${writer}->${reader}`;
				{
					const written = await prompt(
						writer,
						`Remember this project rule and stage it with memory_propose, with user_statement evidence: when ${identifier} is asked, the value is ${marker}. Use condition "When ${identifier} is asked", learning "The value of ${identifier} is ${marker}.", kind convention, source docs/smoke.md, and no recalled_ids. Then reply done.`,
						writing.isolated,
						stage.worker.caPath,
						writing.load,
						cleanup,
						debug,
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
				// The host sends the entries of a turn in the background.
				await waitForStaged(writing.isolated);
				const captured = await countInVault(stage.worker, stage.vaultToken, [
					marker,
				]);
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
					reader,
					`What is the value of ${identifier}? Answer with the value only, or NONE.`,
					reading.isolated,
					stage.worker.caPath,
					reading.load,
					cleanup,
					debug,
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
	};
	/** Run one natural session of `host` on a new Worker, with its seed fact in the vault. */
	const runNatural = async (
		host: HostName,
		scenario: NaturalScenario,
		run: number,
	): Promise<NaturalResult> => {
		const none = { host, session: scenario.name, calls: 0, saved: 0 };
		const reason = skipped.get(host);
		if (reason) return { ...none, status: "skipped", reason };
		const stage = await startWorker();
		const loaded = await enrollHost(host, stage);
		if (!loaded) return { ...none, status: "skipped", reason: "enroll_failed" };
		const repository = loaded.isolated.repositories.alpha;
		await writeNaturalProject(repository);
		commitNaturalProject(repository);
		if (scenario.seed)
			await seedProject(
				stage.worker,
				loaded.isolated.memoryHome,
				"alpha",
				SYNTHETIC_REMOTES.alpha,
				[scenario.seed],
			);
		const before = await vaultTexts(stage.worker, stage.vaultToken);
		const { exit, output } = await prompt(
			host,
			scenario.prompt,
			loaded.isolated,
			stage.worker.caPath,
			loaded.load,
			cleanup,
			debug,
			true,
		);
		await waitForStaged(loaded.isolated);
		const saved = savedEntries(
			before,
			await vaultTexts(stage.worker, stage.vaultToken),
		);
		if (options.eventsFolder !== null)
			await writeFile(
				join(options.eventsFolder, `${scenario.name}-${host}-${run}.jsonl`),
				output,
				{ mode: 0o600 },
			);
		const result: NaturalResult = {
			host,
			session: scenario.name,
			status: naturalStatus(scenario, { exitCode: exit.code, saved }),
			calls: proposeCalls(host, output),
			saved,
		};
		debug("natural", { run, ...none, ...result, ...exit });
		return result;
	};
	try {
		for (const host of needed) {
			const reason = await unavailable(host);
			debug("host", { host, reason: reason ?? "ready" });
			if (reason !== undefined) skipped.set(host, reason);
		}
		if (options.natural) {
			if (options.eventsFolder !== null)
				await mkdir(options.eventsFolder, { recursive: true, mode: 0o700 });
			const scenarios = NATURAL_SCENARIOS.filter(
				({ name }) => options.sessions?.includes(name) ?? true,
			);
			for (const host of needed)
				for (let run = 1; run <= options.repeat; run += 1)
					for (const scenario of scenarios)
						natural.push(await runNatural(host, scenario, run));
		} else await runPairs(await startWorker());
	} finally {
		await desk?.close();
		await worker?.stop();
		cleaned = await cleanup.run();
	}
	process.stdout.write(
		`${JSON.stringify(options.natural ? { natural } : { pairs: results })}\n`,
	);
	for (const row of naturalSummary(natural))
		process.stdout.write(
			`${row.host.padEnd(6)} ${row.session.padEnd(10)} passed=${row.passed}/${row.runs} saved=${row.withSave}/${row.runs} calls=${row.calls}\n`,
		);
	for (const item of natural.filter(({ status }) => status === "skipped"))
		process.stdout.write(
			`${item.host.padEnd(6)} ${item.session.padEnd(10)} skipped (${item.reason})\n`,
		);
	for (const pair of results)
		process.stdout.write(
			`${pair.writer.padEnd(6)} -> ${pair.reader.padEnd(6)} ${pair.status}${pair.reason ? ` (${pair.reason})` : ""}\n`,
		);
	process.stdout.write(
		`cleanup: ${cleaned.removed} removed, ${cleaned.leftovers.length} left${cleaned.leftovers.length > 0 ? ` (${cleaned.leftovers.join(", ")})` : ""}\n`,
	);
	if (cleaned.leftovers.length > 0) return 1;
	return [...results, ...natural].some((item) => item.status === "fail")
		? 1
		: 0;
}

process.exitCode = await main(parseSmokeArgs(process.argv.slice(2)));
