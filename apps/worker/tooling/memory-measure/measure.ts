/**
 * One measurement run of the memory harness (OAB-76.7) against the local Worker.
 *
 * Steps:
 * 1. Build fresh host bundles, start the local Worker, open the consent desk, and issue a vault
 *    token for the sync writes and the vault scans.
 * 2. Seed the fixture facts of `alpha` and `beta` through the real capture route.
 * 3. For each host in turn: enroll a fresh isolated home with the host's own program bundle,
 *    check the binding with `status`, and run 100 fixture turns in four sessions of 25.
 * 4. Scan the vault and the local memory state for capture markers, the seeded secret and the
 *    hostile marker.
 * 5. Mixed load: turn on the semantic recall path as the owner, so a recall holds its read slot
 *    while the fake embedding waits. Then run one more session per host, all hosts in parallel,
 *    with ordinary sync writes and bursts of direct recalls at the same time. The bursts take
 *    both read slots of the vault with a holder grant and then send recalls with each host
 *    grant, which the Worker must deny at once.
 *
 * The run returns observations only (see `observations.ts`). Every temporary folder is deleted
 * at the end, also after a failure.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	buildHostBundles,
	type HostBundles,
} from "@worker-tooling/memory-measure/bundles";
import {
	type ConsentDesk,
	createIsolatedHome,
	enrollRepository,
	type IsolatedHome,
	memoryEnv,
	openConsentDesk,
	removeHome,
	SYNTHETIC_REMOTES,
} from "@worker-tooling/memory-measure/enroll";
import {
	expandTurns,
	HOSTILE_MARKER,
	HOSTS,
	type HostName,
	hostMarkerPrefix,
	seededSecret,
} from "@worker-tooling/memory-measure/fixtures";
import { MEMORY_READS_IN_FLIGHT } from "@worker-tooling/memory-measure/gates";
import {
	runHostSession,
	SESSION_TURNS,
} from "@worker-tooling/memory-measure/hosts";
import type {
	HostRun,
	MeasurementRun,
	MixedLoadResult,
	TurnObservation,
} from "@worker-tooling/memory-measure/observations";
import { waitForStaged } from "@worker-tooling/memory-measure/staged";
import {
	bindingToken,
	countInLocalState,
	countInTexts,
	hasRecallRoute,
	memoryBursts,
	seedProject,
	syncWrites,
	vaultTexts,
} from "@worker-tooling/memory-measure/vault";
import {
	issueVaultToken,
	type LocalWorker,
	setSemanticBudget,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";

/** Promise form of `execFile` for the status program. */
const run = promisify(execFile);

/** Turns of each host in the mixed-load phase. */
export const MIXED_TURNS = 10;

/** Ordinary sync writes of the mixed-load phase. */
export const MIXED_SYNC_WRITES = 40;

/**
 * Shape of the direct recall bursts of the mixed-load phase: four rounds, each with one holder
 * recall per read slot of the vault, then two recalls per host grant 100 ms later. The fake
 * embedding holds a recall for 300 ms, so the holders still hold both slots when the host
 * recalls come.
 */
export const MIXED_MEMORY_BURSTS = {
	rounds: 4,
	holders: MEMORY_READS_IN_FLIGHT,
	perHost: 2,
	staggerMs: 100,
} as const;

/** Options of one local run. */
export interface LocalRunOptions {
	/** Hosts to run, all three by default. */
	hosts?: readonly HostName[];
	/** Turns per host, 100 by default. A lower value is only for a quick manual check. */
	turnsPerHost?: number;
	/** Whether to run the mixed-load phase. Default `true`. */
	mixedLoad?: boolean;
	/** Progress line callback. It receives phase names and counts only. */
	progress?: (line: string) => void;
}

/** Result of one local run: observations and whether the Worker serves the recall route. */
export interface LocalRunResult {
	/** Observations. */
	run: MeasurementRun;
	/** Whether `POST /memory/v1/recall` exists, so the recall gates can run. */
	recallRoute: boolean;
	/** Wall time of the whole run, in milliseconds. */
	durationMs: number;
}

/** Shared state of one run. */
interface RunContext {
	/** Local Worker. */
	worker: LocalWorker;
	/** Consent desk. */
	desk: ConsentDesk;
	/** Vault token. */
	vaultToken: string;
	/** Work folder of the run. */
	work: string;
	/** Isolated homes to delete at the end. */
	homes: IsolatedHome[];
}

/** Enroll `project` in a new isolated home with `bundles` and check its binding. */
async function enrolledHome(
	context: RunContext,
	label: string,
	bundles: HostBundles,
	project: "alpha" | "beta",
): Promise<{ isolated: IsolatedHome; enrolled: boolean; bound: boolean }> {
	const isolated = await createIsolatedHome(label);
	context.homes.push(isolated);
	const outcome = await enrollRepository({
		isolated,
		project,
		programPath: bundles.cli,
		worker: context.worker,
		desk: context.desk,
	});
	let bound = false;
	if (outcome.enrolled) {
		const { stdout } = await run("node", [bundles.cli, "status"], {
			cwd: isolated.repositories[project],
			env: memoryEnv(isolated, context.worker),
		});
		bound = stdout.includes("Bound: ");
	}
	return { isolated, enrolled: outcome.enrolled, bound };
}

/**
 * Wait for every leg. When one leg rejects, abort `stop` at once, so the driver children of the
 * other legs end. Then wait until every leg settles and throw the first rejection.
 */
async function allOrStop<T>(
	legs: Promise<T>[],
	stop: AbortController,
): Promise<T[]> {
	for (const leg of legs) leg.catch(() => stop.abort());
	const settled = await Promise.allSettled(legs);
	const failed = settled.find((leg) => leg.status === "rejected");
	if (failed) throw failed.reason;
	return settled.map((leg) => (leg as PromiseFulfilledResult<T>).value);
}

/**
 * Run `turns` of one host in sessions of {@link SESSION_TURNS}, from session `first`. An abort
 * of `signal` kills the running driver child and rejects.
 */
async function runSessions(
	host: HostName,
	bundles: HostBundles,
	isolated: IsolatedHome,
	worker: { caPath?: string },
	turns: ReturnType<typeof expandTurns>,
	first: number,
	signal?: AbortSignal,
): Promise<{ startupMs: number[]; turns: TurnObservation[] }> {
	const startupMs: number[] = [];
	const observations: TurnObservation[] = [];
	for (let start = 0; start < turns.length; start += SESSION_TURNS) {
		const output = await runHostSession({
			host,
			bundles,
			isolated,
			worker,
			session: first + start / SESSION_TURNS,
			turns: turns.slice(start, start + SESSION_TURNS),
			signal,
		});
		startupMs.push(output.startupMs);
		observations.push(...output.observations);
	}
	return { startupMs, turns: observations };
}

/**
 * Mark each `propose` turn of one host as persisted when its capture marker is in `texts`, and
 * count the leaks of the host: vault files with the seeded secret or the hostile candidate
 * marker next to a capture marker of this host, and local files of the host with the secret.
 */
async function scoreHost(
	texts: readonly string[],
	isolated: IsolatedHome,
	host: HostName,
	turns: TurnObservation[],
): Promise<HostRun["leaks"]> {
	const expanded = new Map(expandTurns(host).map((turn) => [turn.index, turn]));
	const markers = turns.flatMap((turn) =>
		turn.action === "propose" ? [expanded.get(turn.index)?.marker ?? ""] : [],
	);
	const counts = countInTexts(texts, markers);
	for (const turn of turns)
		if (turn.action === "propose")
			turn.persisted =
				(counts.get(expanded.get(turn.index)?.marker ?? "") ?? 0) > 0;
	const own = texts.filter((text) => text.includes(hostMarkerPrefix(host)));
	return {
		secretInVault: own.filter((text) => text.includes(seededSecret())).length,
		secretInLocalState: await countInLocalState(isolated, seededSecret()),
		hostileInVault: own.filter((text) => text.includes(HOSTILE_MARKER)).length,
	};
}

/**
 * Run the whole local measurement. Throws when the Worker, a build, the seeding or a driver
 * fails. A host that does not enroll still runs its turns, so the report shows its failures.
 */
export async function runLocalMeasurement(
	options: LocalRunOptions = {},
): Promise<LocalRunResult> {
	const started = performance.now();
	const progress = options.progress ?? (() => {});
	const hosts = options.hosts ?? HOSTS;
	const turnsPerHost = options.turnsPerHost ?? 100;
	const work = await mkdtemp(join(tmpdir(), "vw-measure-run-"));
	const homes: IsolatedHome[] = [];
	let worker: LocalWorker | undefined;
	let desk: ConsentDesk | undefined;
	const stop = new AbortController();
	try {
		progress("build host bundles");
		const bundles = {} as Record<HostName, HostBundles>;
		for (const host of HOSTS)
			bundles[host] = await buildHostBundles(host, join(work, "bundles"));
		progress("start local Worker");
		worker = await startLocalWorker({ directory: join(work, "worker") });
		// Recall stays literal-only until the mixed-load phase, so the turn gates measure one path.
		await setSemanticBudget(worker, { daily_recalls: 0, monthly_recalls: 0 });
		desk = await openConsentDesk(worker);
		const context: RunContext = {
			worker,
			desk,
			vaultToken: await issueVaultToken(worker),
			work,
			homes,
		};
		progress("seed fixture facts");
		const seeds: Record<"alpha" | "beta", IsolatedHome> = {} as never;
		for (const project of ["alpha", "beta"] as const) {
			const seed = await enrolledHome(
				context,
				`seed-${project}`,
				bundles.claude,
				project,
			);
			if (!seed.enrolled)
				throw new Error(`Seed enrollment of ${project} failed.`);
			await seedProject(
				worker,
				seed.isolated.memoryHome,
				project,
				SYNTHETIC_REMOTES[project],
			);
			seeds[project] = seed.isolated;
		}
		const recallRoute = await hasRecallRoute(worker, seeds.alpha.memoryHome);
		const enrolledHosts: Array<{
			host: HostName;
			enrolled: Awaited<ReturnType<typeof enrolledHome>>;
		}> = [];
		const homesByHost = new Map<HostName, IsolatedHome>();
		for (const host of hosts) {
			progress(`enroll ${host}`);
			const enrolled = await enrolledHome(
				context,
				host,
				bundles[host],
				"alpha",
			);
			homesByHost.set(host, enrolled.isolated);
			enrolledHosts.push({ host, enrolled });
		}
		// Each host has its own grant, so the hosts run at the same time. The recall pace of each
		// host keeps its grant under the recall limit per minute.
		progress(`run ${turnsPerHost} turns on ${hosts.join(", ")}`);
		const measured = await allOrStop(
			enrolledHosts.map(({ host, enrolled }) =>
				runSessions(
					host,
					bundles[host],
					enrolled.isolated,
					context.worker,
					expandTurns(host).slice(0, turnsPerHost),
					0,
					stop.signal,
				),
			),
			stop,
		);
		// The hosts send the entries of a turn in the background.
		for (const { enrolled } of enrolledHosts)
			await waitForStaged(enrolled.isolated);
		progress("scan vault");
		const texts = await vaultTexts(context.worker, context.vaultToken);
		const runs: HostRun[] = [];
		for (const [position, { host, enrolled }] of enrolledHosts.entries()) {
			const observed = measured[position] ?? { startupMs: [], turns: [] };
			runs.push({
				host,
				enrolled: enrolled.enrolled,
				bound: enrolled.bound,
				startupMs: observed.startupMs,
				turns: observed.turns,
				leaks: await scoreHost(texts, enrolled.isolated, host, observed.turns),
			});
		}
		const vaultLeaks = countInTexts(texts, [seededSecret(), HOSTILE_MARKER]);
		let mixed: MixedLoadResult | null = null;
		if (options.mixedLoad !== false) {
			progress("mixed load");
			await setSemanticBudget(context.worker, {
				daily_recalls: 1_000,
				monthly_recalls: 10_000,
			});
			const burstGrants = {
				holder: await bindingToken(seeds.alpha.memoryHome),
				hosts: await Promise.all(
					hosts.flatMap((host) => {
						const isolated = homesByHost.get(host);
						return isolated
							? [
									bindingToken(isolated.memoryHome).then((token) => ({
										host,
										token,
									})),
								]
							: [];
					}),
				),
			};
			const sessions = Math.ceil(turnsPerHost / SESSION_TURNS);
			const hostLegs = allOrStop(
				hosts.map(async (host) => {
					const isolated = homesByHost.get(host);
					if (!isolated) return 0;
					const extra = await runSessions(
						host,
						bundles[host],
						isolated,
						context.worker,
						expandTurns(host).slice(0, MIXED_TURNS),
						sessions,
						stop.signal,
					);
					return extra.turns.length;
				}),
				stop,
			);
			const writesLeg = syncWrites(
				context.worker,
				context.vaultToken,
				MIXED_SYNC_WRITES,
				4,
			);
			const burstsLeg = memoryBursts(
				context.worker,
				burstGrants,
				MIXED_MEMORY_BURSTS,
			);
			const [hostTurns, writes, bursts] = (await allOrStop<unknown>(
				[hostLegs, writesLeg, burstsLeg],
				stop,
			)) as [number[], Awaited<typeof writesLeg>, Awaited<typeof burstsLeg>];
			mixed = {
				hostTurns: hostTurns.reduce((sum, count) => sum + count, 0),
				syncWrites: writes.writes,
				syncWriteFailures: writes.failures,
				...bursts,
			};
		}
		return {
			run: {
				target: "local",
				hosts: runs,
				mixed,
				vault: {
					secretFiles: vaultLeaks.get(seededSecret()) ?? 0,
					hostileFiles: vaultLeaks.get(HOSTILE_MARKER) ?? 0,
				},
			},
			recallRoute,
			durationMs: performance.now() - started,
		};
	} finally {
		stop.abort();
		await desk?.close();
		await worker?.stop();
		for (const home of homes) await removeHome(home);
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * Run the fixture turns against a live service at `origin`, for the later pilot. The run never
 * seeds facts and has no vault token, so it does not scan the vault and runs no mixed load.
 * Each host enrolls through the system browser: the owner approves each consent by hand within
 * five minutes. The grants stay in the file secret store of a temporary memory home, which the
 * run deletes at the end.
 *
 * Effects on the target: the verified-capture turns write capture notes into the bound project
 * of the target vault, and the run does not delete them. Run it only against a vault whose
 * memory root is the pilot root. The owner revokes the grants and removes the synthetic notes
 * in the owner console afterwards. `recallRoute` comes from one recall probe per grant.
 */
export async function runLiveMeasurement(
	origin: string,
	options: LocalRunOptions = {},
): Promise<LocalRunResult> {
	const started = performance.now();
	const progress = options.progress ?? (() => {});
	const hosts = options.hosts ?? HOSTS;
	const turnsPerHost = options.turnsPerHost ?? 100;
	const work = await mkdtemp(join(tmpdir(), "vw-measure-live-"));
	const homes: IsolatedHome[] = [];
	try {
		const runs: HostRun[] = [];
		const live = { origin, fetch: globalThis.fetch.bind(globalThis) };
		let recallRoute = false;
		for (const host of hosts) {
			const bundles = await buildHostBundles(host, join(work, "bundles"));
			const isolated = await createIsolatedHome(`live-${host}`);
			homes.push(isolated);
			progress(`enroll ${host}: approve the consent page in the browser`);
			const outcome = await enrollRepository({
				isolated,
				project: "alpha",
				programPath: bundles.cli,
				worker: { origin },
				timeoutMs: 6 * 60_000,
			});
			let bound = false;
			if (outcome.enrolled) {
				const { stdout } = await run("node", [bundles.cli, "status"], {
					cwd: isolated.repositories.alpha,
					env: memoryEnv(isolated, {}),
				});
				bound = stdout.includes("Bound: ");
				// The probe spends one recall of the new grant. A 404 means no recall route.
				recallRoute ||= await hasRecallRoute(live, isolated.memoryHome);
			}
			progress(`run ${turnsPerHost} turns on ${host}`);
			const measured = await runSessions(
				host,
				bundles,
				isolated,
				{},
				expandTurns(host).slice(0, turnsPerHost),
				0,
			);
			runs.push({
				host,
				enrolled: outcome.enrolled,
				bound,
				startupMs: measured.startupMs,
				turns: measured.turns,
				leaks: {
					secretInVault: 0,
					secretInLocalState: await countInLocalState(isolated, seededSecret()),
					hostileInVault: 0,
				},
			});
		}
		return {
			run: { target: "live", hosts: runs, mixed: null, vault: null },
			recallRoute,
			durationMs: performance.now() - started,
		};
	} finally {
		for (const home of homes) await removeHome(home);
		await rm(work, { recursive: true, force: true });
	}
}
