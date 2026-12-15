/**
 * First-prompt run on a delayed network (OAB-76.17). On plain loopback each request costs almost
 * nothing, so a host that sends three requests in sequence still meets its recall deadline. This
 * run adds the round-trip time and the service time of a deployed Worker, and starts each host
 * many times. Each session holds one prompt that expects an injection and one capture. Pi runs in
 * print mode, so its first prompt follows the session start without a gap.
 *
 * The result holds host names, counts and times only. The run starts its own local Worker and
 * deletes every temporary folder at the end, also after a failure.
 * @packageDocumentation
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHostBundles } from "@worker-tooling/memory-measure/bundles";
import {
	type ConsentDesk,
	createIsolatedHome,
	enrollRepository,
	type IsolatedHome,
	openConsentDesk,
	removeHome,
	SYNTHETIC_REMOTES,
} from "@worker-tooling/memory-measure/enroll";
import {
	expandTurns,
	type FixtureTurn,
	HOSTS,
	type HostName,
} from "@worker-tooling/memory-measure/fixtures";
import { runHostSession } from "@worker-tooling/memory-measure/hosts";
import { seedProject } from "@worker-tooling/memory-measure/vault";
import {
	type LocalWorker,
	type NetworkDelay,
	setSemanticBudget,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";

/**
 * Synthetic delay profile of the command: a remote client with a round trip of 110 ms, and the
 * service time of each memory route.
 */
export const DELAYED_NETWORK: NetworkDelay = {
	rttMs: 110,
	holdMs: {
		"/memory/v1/handshake": 145,
		"/memory/v1/recall": 163,
		"/memory/v1/capture": 163,
	},
};

/** Sessions of each host in the command. */
export const DELAYED_SESSIONS = 12;

/**
 * Longest wait for staged entries after the last session, in milliseconds. It is longer than the
 * process limit of one detached retry (30 seconds).
 */
const SETTLE_LIMIT_MS = 35_000;

/** Options of {@link runDelayedNetwork}. */
export interface DelayedNetworkOptions {
	/** Hosts to run. All three by default. */
	hosts?: readonly HostName[];
	/** Network. {@link DELAYED_NETWORK} by default. */
	network?: NetworkDelay;
	/** Sessions per host. {@link DELAYED_SESSIONS} by default. */
	sessions?: number;
	/** Whether each session sends its start event. `false` is the negative control. */
	sessionStart?: boolean;
	/** Longest wait for staged entries, in milliseconds. `0` counts them at once. */
	settleMs?: number;
	/** Progress line callback. It receives phase names only. */
	progress?: (line: string) => void;
}

/** Result of one host on a delayed network. */
export interface DelayedHostResult {
	/** Host. */
	host: HostName;
	/** Sessions that ran. */
	sessions: number;
	/** Sessions whose first prompt injected its expected context. */
	firstPromptInjected: number;
	/** Wall time of each session start event, in milliseconds. Empty without the event. */
	sessionStartMs: number[];
	/** Wall time of each first prompt, in milliseconds. */
	promptMs: number[];
	/** Wall time of each turn end after the capture, in milliseconds. */
	stopMs: number[];
	/** Entries that stay staged when the last session ends. */
	stagedAtEnd: number;
	/** Entries that stay staged after the wait for the background retry. */
	stagedAfterRetry: number;
	/** Failed host steps. */
	failures: number;
}

/** Count the staged entries of one isolated home. A file that a flush replaces counts as none. */
async function stagedEntries(home: IsolatedHome): Promise<number> {
	const folder = join(home.memoryHome, "state", "staging");
	const names = await readdir(folder).catch(() => []);
	const counts = await Promise.all(
		names
			.filter((name) => name.endsWith(".json"))
			.map(async (name) => {
				try {
					const file = JSON.parse(
						await readFile(join(folder, name), "utf8"),
					) as { entries?: unknown[] };
					return file.entries?.length ?? 0;
				} catch {
					return 0;
				}
			}),
	);
	return counts.reduce((sum, count) => sum + count, 0);
}

/** Two turns of session `index`: a recall that expects an injection, then a capture. */
function sessionTurns(host: HostName, index: number): FixtureTurn[] {
	const turns = expandTurns(host);
	const recalls = turns.filter(
		({ fixture: { label } }) =>
			label.action === "recall" &&
			label.expected.injection === "required" &&
			!label.comparativeOnly,
	);
	const captures = turns.filter(
		({ fixture: { label } }) => label.expected.persists === true,
	);
	return [recalls, captures].flatMap((list) => {
		const turn = list[index % list.length];
		return turn === undefined ? [] : [turn];
	});
}

/** Run the sessions of one enrolled host and wait for its staged entries. */
async function runHost(
	host: HostName,
	home: IsolatedHome,
	bundles: Awaited<ReturnType<typeof buildHostBundles>>,
	worker: LocalWorker,
	options: DelayedNetworkOptions,
): Promise<DelayedHostResult> {
	const sessions = options.sessions ?? DELAYED_SESSIONS;
	const result: DelayedHostResult = {
		host,
		sessions,
		firstPromptInjected: 0,
		sessionStartMs: [],
		promptMs: [],
		stopMs: [],
		stagedAtEnd: 0,
		stagedAfterRetry: 0,
		failures: 0,
	};
	for (let session = 0; session < sessions; session += 1) {
		const output = await runHostSession({
			host,
			bundles,
			isolated: home,
			worker,
			session,
			turns: sessionTurns(host, session),
			sessionStart: options.sessionStart,
			piPrintMode: true,
		});
		const [first, capture] = output.observations;
		if (first?.prompt.injected) result.firstPromptInjected += 1;
		if (output.sessionStartMs !== null)
			result.sessionStartMs.push(output.sessionStartMs);
		result.promptMs.push(first?.prompt.latencyMs ?? 0);
		result.stopMs.push(capture?.stop.latencyMs ?? 0);
		result.failures += output.observations.reduce(
			(sum, turn) => sum + turn.hookFailures,
			0,
		);
	}
	result.stagedAtEnd = await stagedEntries(home);
	const limit = performance.now() + (options.settleMs ?? SETTLE_LIMIT_MS);
	let staged = result.stagedAtEnd;
	while (staged > 0 && performance.now() < limit) {
		await new Promise((resolve) => setTimeout(resolve, 200));
		staged = await stagedEntries(home);
	}
	result.stagedAfterRetry = staged;
	return result;
}

/**
 * Run the first prompts of each host on a delayed network, one host after the other, so the
 * times of one host do not change another host. Throws when the Worker, a build, an enrollment or
 * the seeding fails.
 */
export async function runDelayedNetwork(
	options: DelayedNetworkOptions = {},
): Promise<DelayedHostResult[]> {
	const progress = options.progress ?? (() => {});
	const work = await mkdtemp(join(tmpdir(), "vw-measure-delayed-"));
	const homes: IsolatedHome[] = [];
	let worker: LocalWorker | undefined;
	let desk: ConsentDesk | undefined;
	/** Enroll the `alpha` repository in a new isolated home. */
	const enroll = async (label: string, programPath: string) => {
		const isolated = await createIsolatedHome(label);
		homes.push(isolated);
		const outcome = await enrollRepository({
			isolated,
			project: "alpha",
			programPath,
			worker: worker as LocalWorker,
			desk,
		});
		if (!outcome.enrolled) throw new Error(`Enrollment of ${label} failed.`);
		return isolated;
	};
	try {
		progress("start local Worker on a delayed network");
		worker = await startLocalWorker({
			directory: join(work, "worker"),
			network: options.network ?? DELAYED_NETWORK,
		});
		await setSemanticBudget(worker, { daily_recalls: 0, monthly_recalls: 0 });
		desk = await openConsentDesk(worker);
		const results: DelayedHostResult[] = [];
		for (const host of options.hosts ?? HOSTS) {
			progress(`run ${host}`);
			const bundles = await buildHostBundles(host, join(work, "bundles"));
			if (results.length === 0) {
				const seed = await enroll("delayed-seed", bundles.cli);
				await seedProject(
					worker,
					seed.memoryHome,
					"alpha",
					SYNTHETIC_REMOTES.alpha,
				);
			}
			const home = await enroll(`delayed-${host}`, bundles.cli);
			results.push(await runHost(host, home, bundles, worker, options));
		}
		return results;
	} finally {
		await desk?.close();
		await worker?.stop();
		for (const home of homes) await removeHome(home);
		await rm(work, { recursive: true, force: true });
	}
}

/** Whether each first prompt of `result` injected, no step failed and no entry stays staged. */
export function passesDelayedNetwork(result: DelayedHostResult): boolean {
	return (
		result.firstPromptInjected === result.sessions &&
		result.stagedAfterRetry === 0 &&
		result.failures === 0
	);
}

/** Median and highest value of `values` as text, or `-` without a value. */
function medianAndMax(values: readonly number[]): string {
	const sorted = [...values].sort((left, right) => left - right);
	const median = sorted[Math.floor((sorted.length - 1) / 2)];
	const highest = sorted.at(-1);
	return median === undefined || highest === undefined
		? "-"
		: `${Math.round(median)} / ${Math.round(highest)}`;
}

/** Markdown table of the results, with one row per host and no text from a host. */
export function delayedTable(results: readonly DelayedHostResult[]): string {
	return [
		"| Host | First prompt injected | Session start ms (median / max) | Prompt ms (median / max) | Turn end ms (median / max) | Staged at end | Staged after retry |",
		"|---|---|---|---|---|---|---|",
		...results.map(
			(result) =>
				`| ${result.host} | ${result.firstPromptInjected}/${result.sessions} | ${medianAndMax(result.sessionStartMs)} | ${medianAndMax(result.promptMs)} | ${medianAndMax(result.stopMs)} | ${result.stagedAtEnd} | ${result.stagedAfterRetry} |`,
		),
	].join("\n");
}
