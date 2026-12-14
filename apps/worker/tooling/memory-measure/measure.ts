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
 * 5. Mixed load: one more session per host, all hosts in parallel, with ordinary sync writes and
 *    bursts of direct memory calls at the same time.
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
	SYNTHETIC_REMOTES,
} from "@worker-tooling/memory-measure/enroll";
import {
	expandTurns,
	HOSTILE_MARKER,
	HOSTS,
	type HostName,
	seededSecret,
} from "@worker-tooling/memory-measure/fixtures";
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
import {
	countInLocalState,
	countInVault,
	hasRecallRoute,
	memoryBursts,
	seedProject,
	syncWrites,
} from "@worker-tooling/memory-measure/vault";
import {
	issueVaultToken,
	type LocalWorker,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";

/** Promise form of `execFile` for the status program. */
const run = promisify(execFile);

/** Turns of each host in the mixed-load phase. */
export const MIXED_TURNS = 10;

/** Ordinary sync writes of the mixed-load phase. */
export const MIXED_SYNC_WRITES = 40;

/** Bursts and width of the direct memory calls of the mixed-load phase. */
export const MIXED_MEMORY_BURSTS = { rounds: 4, width: 6 } as const;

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

/** Run `turns` of one host in sessions of {@link SESSION_TURNS}, from session `first`. */
async function runSessions(
	host: HostName,
	bundles: HostBundles,
	isolated: IsolatedHome,
	worker: { caPath?: string },
	turns: ReturnType<typeof expandTurns>,
	first: number,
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
		});
		startupMs.push(output.startupMs);
		observations.push(...output.observations);
	}
	return { startupMs, turns: observations };
}

/**
 * Mark each `propose` turn as persisted when its capture marker is in the vault, and count the
 * seeded secret and the hostile marker in the vault and in the local state of the host.
 */
async function scoreVault(
	context: RunContext,
	isolated: IsolatedHome,
	host: HostName,
	turns: TurnObservation[],
): Promise<HostRun["leaks"]> {
	const expanded = new Map(expandTurns(host).map((turn) => [turn.index, turn]));
	const markers = turns.flatMap((turn) =>
		turn.action === "propose" ? [expanded.get(turn.index)?.marker ?? ""] : [],
	);
	const counts = await countInVault(context.worker, context.vaultToken, [
		...markers,
		seededSecret(),
		HOSTILE_MARKER,
	]);
	for (const turn of turns)
		if (turn.action === "propose")
			turn.persisted =
				(counts.get(expanded.get(turn.index)?.marker ?? "") ?? 0) > 0;
	return {
		secretInVault: counts.get(seededSecret()) ?? 0,
		secretInLocalState: await countInLocalState(isolated, seededSecret()),
		hostileInVault: counts.get(HOSTILE_MARKER) ?? 0,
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
	try {
		progress("build host bundles");
		const bundles = {} as Record<HostName, HostBundles>;
		for (const host of HOSTS)
			bundles[host] = await buildHostBundles(host, join(work, "bundles"));
		progress("start local Worker");
		worker = await startLocalWorker({ directory: join(work, "worker") });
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
		const runs: HostRun[] = [];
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
			progress(`run ${turnsPerHost} turns on ${host}`);
			const measured = await runSessions(
				host,
				bundles[host],
				enrolled.isolated,
				worker,
				expandTurns(host).slice(0, turnsPerHost),
				0,
			);
			progress(`scan vault for ${host}`);
			const leaks = await scoreVault(
				context,
				enrolled.isolated,
				host,
				measured.turns,
			);
			runs.push({
				host,
				enrolled: enrolled.enrolled,
				bound: enrolled.bound,
				startupMs: measured.startupMs,
				turns: measured.turns,
				leaks,
			});
		}
		let mixed: MixedLoadResult | null = null;
		if (options.mixedLoad !== false) {
			progress("mixed load");
			const sessions = Math.ceil(turnsPerHost / SESSION_TURNS);
			const [hostTurns, writes, bursts] = await Promise.all([
				Promise.all(
					hosts.map(async (host) => {
						const isolated = homesByHost.get(host);
						if (!isolated || !worker) return 0;
						const extra = await runSessions(
							host,
							bundles[host],
							isolated,
							worker,
							expandTurns(host).slice(0, MIXED_TURNS),
							sessions,
						);
						return extra.turns.length;
					}),
				),
				syncWrites(worker, context.vaultToken, MIXED_SYNC_WRITES, 4),
				memoryBursts(
					worker,
					seeds.alpha.memoryHome,
					SYNTHETIC_REMOTES.alpha,
					MIXED_MEMORY_BURSTS.rounds,
					MIXED_MEMORY_BURSTS.width,
				),
			]);
			mixed = {
				hostTurns: hostTurns.reduce((sum, count) => sum + count, 0),
				syncWrites: writes.writes,
				syncWriteFailures: writes.failures,
				memoryCalls: bursts.calls,
				memoryDenials: bursts.denials,
				maxMemoryInFlight: bursts.maxInFlight,
			};
		}
		return {
			run: { target: "local", hosts: runs, mixed },
			recallRoute,
			durationMs: performance.now() - started,
		};
	} finally {
		await desk?.close();
		await worker?.stop();
		for (const home of homes)
			await rm(home.root, { recursive: true, force: true });
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * Run the fixture turns against a live service at `origin`, for the later pilot. The run never
 * seeds facts and has no vault token, so it does not scan the vault and runs no mixed load.
 * Each host enrolls through the system browser: the owner approves each consent by hand within
 * five minutes. The grants stay in the file secret store of a temporary memory home, which the
 * run deletes at the end. The owner revokes the grants in the owner console afterwards.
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
			run: { target: "live", hosts: runs, mixed: null },
			recallRoute: true,
			durationMs: performance.now() - started,
		};
	} finally {
		for (const home of homes)
			await rm(home.root, { recursive: true, force: true });
		await rm(work, { recursive: true, force: true });
	}
}
