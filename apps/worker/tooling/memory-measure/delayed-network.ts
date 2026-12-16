/**
 * Waits that a user feels, on a delayed network (OAB-76.17, OAB-76.20). On plain loopback each
 * request costs almost nothing, so a host that sends three requests in sequence still meets its
 * recall deadline. This run adds the round-trip time and the service time of a deployed Worker.
 * Each session holds prompts that expect an injection and captures, in turns, and one plain Bash
 * command in each turn, then a failed command with a new error signature. Pi runs in print mode, so its first prompt follows the session start
 * without a gap. One more session per host has an idle gap and then an expired token.
 *
 * The result holds host names, route paths, counts and times only. The run starts its own local Worker and
 * deletes every temporary folder at the end, also after a failure.
 * @packageDocumentation
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import {
	stagedEntries,
	waitForStaged,
} from "@worker-tooling/memory-measure/staged";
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

/** Sessions of each host in the command. With {@link DELAYED_TURNS}, 100 prompts per host. */
export const DELAYED_SESSIONS = 4;

/** Turns of each session in the command. */
export const DELAYED_TURNS = 25;

/** Idle gap of the command, in milliseconds: 10 minutes, longer than a connection stays open. */
export const DELAYED_IDLE_MS = 10 * 60_000;

/** Limits of the waits that a user feels, in milliseconds (OAB-76.20). */
export const DELAYED_LIMITS = {
	promptP50: 500,
	promptP95: 1_000,
	turnEndP95: 150,
	bashP95: 30,
	failedP95: 1_000,
} as const;

/** Options of {@link runDelayedNetwork}. */
export interface DelayedNetworkOptions {
	/** Hosts to run. All three by default. */
	hosts?: readonly HostName[];
	/** Network. {@link DELAYED_NETWORK} by default. */
	network?: NetworkDelay;
	/** Sessions per host. {@link DELAYED_SESSIONS} by default. */
	sessions?: number;
	/** Turns per session. {@link DELAYED_TURNS} by default. */
	turns?: number;
	/** Idle gap of the extra session, in milliseconds. Absent: no extra session. */
	idleMs?: number;
	/** Whether each session sends its start event. `false` is the negative control. */
	sessionStart?: boolean;
	/** Longest wait for staged entries, in milliseconds. `0` counts them at once. */
	settleMs?: number;
	/** Progress line callback. It receives phase names only. */
	progress?: (line: string) => void;
}

/** Times of one request of the resident process, as the memory core writes them. */
export interface RequestTimes {
	/** Route path. */
	path: string;
	/** Whether the request used a connection that was already open. */
	reused: boolean;
	/** Time to an open connection, in milliseconds. */
	connect_ms: number;
	/** Time to write the request, in milliseconds. */
	send_ms: number;
	/** Time to the first reply byte, in milliseconds. */
	wait_ms: number;
	/** HTTP status, or `null` without a reply. */
	status: number | null;
}

/** Prompts of the extra session: at the start, after the idle gap, and with an expired token. */
export interface GapResult {
	/** Length of the idle gap, in milliseconds. */
	idleMs: number;
	/** Wall time of each of the three prompts, in milliseconds. */
	promptMs: number[];
	/** Whether each of the three prompts injected its expected context. */
	injected: boolean[];
}

/** Result of one host on a delayed network. */
export interface DelayedHostResult {
	/** Host. */
	host: HostName;
	/** Sessions that ran. */
	sessions: number;
	/** Sessions whose first prompt injected its expected context. */
	firstPromptInjected: number;
	/** Prompts that expect an injection, in every turn. */
	expectedInjections: number;
	/** Prompts that expect an injection and injected one. */
	injections: number;
	/** Wall time of each session start event, in milliseconds. Empty without the event. */
	sessionStartMs: number[];
	/** Wall time of each prompt, in milliseconds. */
	promptMs: number[];
	/** Wall time of each turn end, in milliseconds. */
	stopMs: number[];
	/** Wall time of each plain Bash command event, in milliseconds. */
	bashMs: number[];
	/** Wall time of each failed command event, in milliseconds. Each one makes a recall. */
	failedMs: number[];
	/** Sessions in which a failed command injected its fact. */
	failuresInjected: number;
	/** Entries that stay staged when the last session ends. */
	stagedAtEnd: number;
	/** Entries that stay staged after the wait for the background retry. */
	stagedAfterRetry: number;
	/** Failed host steps. */
	failures: number;
	/** Requests of the resident process, without the extra session. */
	timings: RequestTimes[];
	/** Extra session with the gaps, or `null` when it did not run. */
	gaps: GapResult | null;
}

/** Turns of `host` that expect an injection, and turns whose candidate persists. */
function turnLists(host: HostName): {
	recalls: FixtureTurn[];
	captures: FixtureTurn[];
} {
	const turns = expandTurns(host);
	return {
		recalls: turns.filter(
			({ fixture: { label } }) =>
				label.action === "recall" &&
				label.expected.injection === "required" &&
				!label.comparativeOnly,
		),
		captures: turns.filter(
			({ fixture: { label } }) => label.expected.persists === true,
		),
	};
}

/** `count` turns of session `session`: a recall first, then a capture, and so on. */
function sessionTurns(
	host: HostName,
	session: number,
	count: number,
): FixtureTurn[] {
	const { recalls, captures } = turnLists(host);
	return Array.from({ length: count }, (_, index) => {
		const list = index % 2 === 0 ? recalls : captures;
		const position = session * count + index;
		const turn = list[Math.floor(position / 2) % list.length];
		if (turn === undefined) throw new Error(`No fixture turn for ${host}.`);
		return { ...turn, index };
	});
}

/** Read the request times that the resident processes wrote to `path`. */
async function readTimings(path: string): Promise<RequestTimes[]> {
	const text = await readFile(path, "utf8").catch(() => "");
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line) as RequestTimes);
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
	const timingsPath = join(home.root, "timings.jsonl");
	const result: DelayedHostResult = {
		host,
		sessions,
		firstPromptInjected: 0,
		expectedInjections: 0,
		injections: 0,
		sessionStartMs: [],
		promptMs: [],
		stopMs: [],
		bashMs: [],
		failedMs: [],
		failuresInjected: 0,
		stagedAtEnd: 0,
		stagedAfterRetry: 0,
		failures: 0,
		timings: [],
		gaps: null,
	};
	for (let session = 0; session < sessions; session += 1) {
		const output = await runHostSession({
			host,
			bundles,
			isolated: home,
			worker,
			session,
			turns: sessionTurns(host, session, options.turns ?? DELAYED_TURNS),
			sessionStart: options.sessionStart,
			piPrintMode: true,
			plainBash: true,
			failedBash: true,
			timingsPath,
		});
		if (output.observations[0]?.prompt.injected)
			result.firstPromptInjected += 1;
		if (output.sessionStartMs !== null)
			result.sessionStartMs.push(output.sessionStartMs);
		if (output.observations.some((turn) => turn.test?.facts.includes("mf17")))
			result.failuresInjected += 1;
		for (const turn of output.observations) {
			result.promptMs.push(turn.prompt.latencyMs);
			result.stopMs.push(turn.stop.latencyMs);
			if (turn.bash) result.bashMs.push(turn.bash.latencyMs);
			if (turn.test) result.failedMs.push(turn.test.latencyMs);
			result.failures += turn.hookFailures;
			if (turn.action !== "recall") continue;
			result.expectedInjections += 1;
			if (turn.prompt.injected) result.injections += 1;
		}
	}
	result.stagedAtEnd = await stagedEntries(home);
	result.stagedAfterRetry = await waitForStaged(home, options.settleMs);
	result.timings = await readTimings(timingsPath);
	return result;
}

/** Run the extra session of one host: a prompt, an idle gap, a prompt, then an expired token. */
async function runGaps(
	host: HostName,
	home: IsolatedHome,
	bundles: Awaited<ReturnType<typeof buildHostBundles>>,
	worker: LocalWorker,
	session: number,
	idleMs: number,
): Promise<GapResult> {
	const { recalls } = turnLists(host);
	const output = await runHostSession({
		host,
		bundles,
		isolated: home,
		worker,
		session,
		turns: recalls.slice(0, 3).map((turn, index) => ({ ...turn, index })),
		gaps: { 1: { ms: idleMs }, 2: { ms: 0, expireToken: true } },
	});
	return {
		idleMs,
		promptMs: output.observations.map((turn) => turn.prompt.latencyMs),
		injected: output.observations.map((turn) => turn.prompt.injected),
	};
}

/**
 * Run the prompts of each host on a delayed network, one host after the other, so the times of
 * one host do not change another host. The extra sessions with the idle gap then run at the same
 * time, because they wait most of the time. Throws when the Worker, a build, an enrollment or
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
		const extra: Array<() => Promise<void>> = [];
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
			const result = await runHost(host, home, bundles, worker, options);
			results.push(result);
			const { idleMs } = options;
			if (idleMs === undefined) continue;
			const target = worker;
			extra.push(async () => {
				result.gaps = await runGaps(
					host,
					home,
					bundles,
					target,
					result.sessions,
					idleMs,
				);
			});
		}
		if (extra.length > 0) progress("run the idle gap");
		// Each session ends before the cleanup of the homes, also when another one fails.
		const gaps = await Promise.allSettled(extra.map((start) => start()));
		const failed = gaps.find((gap) => gap.status === "rejected");
		if (failed) throw failed.reason;
		return results;
	} finally {
		await desk?.close();
		await worker?.stop();
		for (const home of homes) await removeHome(home);
		await rm(work, { recursive: true, force: true });
	}
}

/** Value of `values` at `share` (0 to 1) by the nearest rank, or 0 without a value. */
function percentile(values: readonly number[], share: number): number {
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

/**
 * Names of the gates that `result` fails: each expected injection, the {@link DELAYED_LIMITS}, no
 * staged entry after the wait, no failed step, and an injection after each gap.
 */
export function failedDelayedGates(result: DelayedHostResult): string[] {
	const gates: Array<[string, boolean]> = [
		["injections", result.injections === result.expectedInjections],
		["prompt_p50", percentile(result.promptMs, 0.5) < DELAYED_LIMITS.promptP50],
		[
			"prompt_p95",
			percentile(result.promptMs, 0.95) < DELAYED_LIMITS.promptP95,
		],
		[
			"turn_end_p95",
			percentile(result.stopMs, 0.95) < DELAYED_LIMITS.turnEndP95,
		],
		["bash_p95", percentile(result.bashMs, 0.95) < DELAYED_LIMITS.bashP95],
		[
			"failed_p95",
			percentile(result.failedMs, 0.95) < DELAYED_LIMITS.failedP95,
		],
		["failed_injected", result.failuresInjected === result.sessions],
		["staged", result.stagedAfterRetry === 0],
		["failures", result.failures === 0],
		["gaps", result.gaps?.injected.every(Boolean) ?? true],
	];
	return gates.filter(([, passed]) => !passed).map(([name]) => name);
}

/** p50, p95 and highest value of `values` as text, or `-` without a value. */
function spread(values: readonly number[]): string {
	return values.length === 0
		? "-"
		: [0.5, 0.95, 1]
				.map((share) => percentile(values, share).toFixed(0))
				.join(" / ");
}

/** Markdown table of the results, with one row per host and no text from a host. */
export function delayedTable(results: readonly DelayedHostResult[]): string {
	return [
		"| Host | First prompt injected | All injected | Session start ms (p50 / p95 / max) | Prompt ms | Turn end ms | Plain Bash ms | Failed command ms | Failure injected | Staged at end | Staged after send | Failed gates |",
		"|---|---|---|---|---|---|---|---|---|---|---|---|",
		...results.map(
			(result) =>
				`| ${result.host} | ${result.firstPromptInjected}/${result.sessions} | ${result.injections}/${result.expectedInjections} | ${spread(result.sessionStartMs)} | ${spread(result.promptMs)} | ${spread(result.stopMs)} | ${spread(result.bashMs)} | ${spread(result.failedMs)} | ${result.failuresInjected}/${result.sessions} | ${result.stagedAtEnd} | ${result.stagedAfterRetry} | ${failedDelayedGates(result).join(", ") || "none"} |`,
		),
	].join("\n");
}

/** Markdown table of the extra sessions, or `undefined` when none ran. */
export function gapTable(
	results: readonly DelayedHostResult[],
): string | undefined {
	const rows = results.flatMap(({ host, gaps }) =>
		gaps === null
			? []
			: [
					`| ${host} | ${gaps.idleMs / 1_000} | ${gaps.promptMs.map((ms) => ms.toFixed(0)).join(" | ")} | ${gaps.injected.filter(Boolean).length}/3 |`,
				],
	);
	return rows.length === 0
		? undefined
		: [
				"| Host | Idle gap s | First prompt ms | Prompt after the gap ms | Prompt with an expired token ms | Injected |",
				"|---|---|---|---|---|---|",
				...rows,
			].join("\n");
}

/** Markdown table of the request phases by host, route and connection state. */
export function phaseTable(results: readonly DelayedHostResult[]): string {
	const rows = results.flatMap(({ host, timings }) => {
		const groups = new Map<string, RequestTimes[]>();
		for (const item of timings) {
			const key = `${item.path} | ${item.reused ? "kept" : "new"}`;
			groups.set(key, [...(groups.get(key) ?? []), item]);
		}
		return [...groups].map(([key, items]) => {
			const [connect, send, wait] = (
				["connect_ms", "send_ms", "wait_ms"] as const
			).map((phase) => spread(items.map((item) => item[phase])));
			const lost = items.filter((item) => item.status === null).length;
			return `| ${host} | ${key} | ${items.length} | ${connect} | ${send} | ${wait} | ${lost} |`;
		});
	});
	return [
		"| Host | Route | Connection | Requests | Connect ms (p50 / p95 / max) | Send ms | Wait ms | No reply |",
		"|---|---|---|---|---|---|---|---|",
		...rows,
	].join("\n");
}
