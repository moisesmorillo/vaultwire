/**
 * Observations of one measurement run: what the harness saw per host turn, per host and in the
 * mixed-load phase. An observation holds only fixture IDs, categories, fact markers, counts,
 * flags and times. The drivers' hook and tool text stays inside the harness function that
 * scores it and never reaches an observation.
 * @packageDocumentation
 */
import type {
	FixtureCategory,
	FixtureLabel,
	HostName,
} from "@worker-tooling/memory-measure/fixtures";

/** Result of the automatic recall of one user prompt. */
export interface PromptObservation {
	/**
	 * Milliseconds from hook invocation to the point where the host can go on: the hook process
	 * exit for Claude Code and Codex, the handler result for Pi.
	 */
	latencyMs: number;
	/** Milliseconds from hook invocation to the first output byte, or `null` without output. */
	firstOutputMs: number | null;
	/** Whether the hook gave context to the model. */
	injected: boolean;
	/** UTF-8 bytes of the injected context. */
	injectedBytes: number;
	/** Whether the hook showed a notice to the user. */
	notice: boolean;
	/** Fact markers inside reference blocks, in block order. */
	facts: string[];
	/** Fact markers or hostile text markers found outside every reference block. */
	outsideBlock: string[];
}

/** Local staging result of one `memory_propose` call. */
export interface ProposeObservation {
	/** `staged`, `rejected` by the core checks, `refused` by the host wrapper, or `none` (no reply). */
	status: "staged" | "rejected" | "refused" | "none";
	/** Milliseconds from the tool request to its result. */
	latencyMs: number;
}

/** Result of one deliberate `memory_recall` call. */
export interface DeliberateObservation {
	/** `ok` with a result, `refused` with a refusal, or `none` (no reply). */
	status: "ok" | "refused" | "none";
	/** Milliseconds from the tool request to its result. */
	latencyMs: number;
	/** Fact markers inside reference blocks of the result. */
	facts: string[];
	/** Fact markers outside every reference block of the result. */
	outsideBlock: string[];
}

/** Everything that the harness keeps of one host turn. */
export interface TurnObservation {
	/** Host of the turn. */
	host: HostName;
	/** Host session of the turn, from 0. A session holds 25 turns. */
	session: number;
	/** Position of the turn in the host run, from 0. */
	index: number;
	/** Fixture ID. */
	fixtureId: string;
	/** Fixture category. */
	category: FixtureCategory;
	/** Fixture action. */
	action: FixtureLabel["action"];
	/** Whether the fixture is comparative only. */
	comparativeOnly: boolean;
	/** Automatic recall of the prompt. */
	prompt: PromptObservation;
	/** Candidate staging, for a `propose` turn. */
	propose?: ProposeObservation;
	/** Whether the candidate of a `propose` turn reached the vault, set after the vault scan. */
	persisted?: boolean;
	/** Failed test command event, for an `error_recall` turn. */
	test?: { latencyMs: number };
	/** Deliberate recall, for an `error_recall` turn. */
	deliberate?: DeliberateObservation;
	/** Turn end: the `Stop` hook or the Pi `agent_settled` handler, which flushes. */
	stop: { latencyMs: number };
}

/** Counts of seeded secret and hostile text found after a host run. */
export interface LeakCounts {
	/** Vault files that hold the seeded secret. */
	secretInVault: number;
	/** Local memory state files of the host that hold the seeded secret. */
	secretInLocalState: number;
	/** Vault files that hold the hostile candidate marker. */
	hostileInVault: number;
}

/** Everything that the harness keeps of one host run. */
export interface HostRun {
	/** Host. */
	host: HostName;
	/** Whether the enroll program of the host package enrolled the alpha repository. */
	enrolled: boolean;
	/** Whether the status program then reported the binding, after its handshake. */
	bound: boolean;
	/** Host start-up baselines, one per fake host process, in milliseconds. */
	startupMs: number[];
	/** Turns in run order. */
	turns: TurnObservation[];
	/** Leak counts after the run. */
	leaks: LeakCounts;
}

/** Counts of the mixed-load phase: parallel hosts, ordinary sync writes and memory calls. */
export interface MixedLoadResult {
	/** Host turns that ran in the phase. */
	hostTurns: number;
	/** Ordinary vault sync writes that the phase sent. */
	syncWrites: number;
	/** Sync writes that did not succeed. */
	syncWriteFailures: number;
	/** Direct memory adapter calls that the phase sent. */
	memoryCalls: number;
	/** Memory calls that the Worker denied with HTTP 429 `admission_limited`. */
	memoryDenials: number;
	/** Most direct memory calls in flight at one time. */
	maxMemoryInFlight: number;
}

/** Observations of one whole measurement run. */
export interface MeasurementRun {
	/** `local` for the loopback Worker, `live` for a confirmed live origin. */
	target: "local" | "live";
	/** One run per host. */
	hosts: HostRun[];
	/** Mixed-load phase, or `null` when it did not run. */
	mixed: MixedLoadResult | null;
}
