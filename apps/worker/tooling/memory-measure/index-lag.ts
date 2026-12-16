/**
 * Time from a capture to its first semantic match (OAB-76.19), with an index that accepts each
 * vector at once and serves it late, as Vectorize does. The query shares no word with the
 * captured text, so only the semantic path can find the record. The run uses the native alarm of
 * the local Worker and calls the real capture and recall routes.
 *
 * The result holds times only. The embedding is a local fake with a hold of
 * `SEMANTIC_HOLD_MS`, so the times do not include a real Workers AI call.
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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
	bindingToken,
	memoryCall,
	uuidV7,
} from "@worker-tooling/memory-measure/vault";
import {
	type LocalWorker,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";

/** Goal: longest time from a capture to its first semantic match, in milliseconds. */
export const INDEX_LAG_GOAL_MS = 10_000;

/** Time in milliseconds after which the fake index of the command serves an accepted vector. */
const INDEX_SERVE_MS = 180_000;

/**
 * Wait between two recalls for one capture, in milliseconds. With the fake embedding hold, a full
 * run without a match stays near the limit of 60 recalls per grant and minute.
 */
const POLL_MS = 250;

/**
 * Learnings of the captures, one per sample. A recall returns three snippets at most and each
 * fake vector is equal, so the run cannot tell more than three records apart.
 */
const LEARNINGS = [
	"Alpha beacon keeps the first marker.",
	"Bravo beacon keeps the second marker.",
	"Charlie beacon keeps the third marker.",
] as const;

/** Query without a word of {@link LEARNINGS}, so a literal match is not possible. */
const QUERY = "zeppelin";

/** Options of {@link runIndexLag}. */
export interface IndexLagOptions {
	/** Delay of the fake index before it serves a vector. {@link INDEX_SERVE_MS} by default. */
	indexServeMs?: number;
	/** Longest wait for one match, in milliseconds. {@link INDEX_LAG_GOAL_MS} by default. */
	limitMs?: number;
	/** Progress line callback. It receives phase names only. */
	progress?: (line: string) => void;
}

/** Wait `ms` milliseconds. */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Capture each learning, one after the other, and recall until the reply holds its memory ID.
 * Returns the milliseconds from the capture reply to the matching recall reply, or `null` for a
 * record without a match in the limit. Throws when a request fails.
 */
async function measureCaptures(
	worker: LocalWorker,
	token: string,
	limitMs: number,
): Promise<(number | null)[]> {
	const session = `measure-lag-${randomBytes(6).toString("hex")}`;
	const shake = await memoryCall(worker, token, "/memory/v1/handshake", {
		remote: SYNTHETIC_REMOTES.alpha,
		session,
	});
	if (shake.status !== 200)
		throw new Error(`Handshake returned ${shake.status}.`);
	const { epoch } = shake.body as { epoch: string };
	const times: (number | null)[] = [];
	let turn = 0;
	for (const learning of LEARNINGS) {
		const name = `lag-${times.length}`;
		const capture = await memoryCall(worker, token, "/memory/v1/capture", {
			session,
			epoch,
			key: uuidV7(),
			turn: name,
			intent: "create",
			candidate: {
				schema_version: 1,
				kind: "convention",
				condition: "When the beacon starts",
				learning,
				evidence: [
					{
						type: "user_statement",
						observation: "The owner seeded this fixture.",
					},
				],
				source: "docs/memory-measurement.md",
			},
			attestation: [{ type: "user_statement", observed_turn: name }],
			recalled_ids: [],
		});
		if (capture.status !== 200)
			throw new Error(`Capture returned ${capture.status}.`);
		const { memory_id: memoryId } = capture.body as { memory_id: string };
		const start = performance.now();
		let found: number | null = null;
		while (found === null && performance.now() - start < limitMs) {
			turn += 1;
			const recall = await memoryCall(worker, token, "/memory/v1/recall", {
				query: QUERY,
				session,
				turn,
			});
			// 429 is the recall limit of the grant. The next poll tries again.
			if (recall.status !== 200 && recall.status !== 429)
				throw new Error(`Recall returned ${recall.status}.`);
			const { snippets = [] } = recall.body as {
				snippets?: { memory_id: string }[];
			};
			if (snippets.some((snippet) => snippet.memory_id === memoryId))
				found = performance.now() - start;
			else await pause(POLL_MS);
		}
		times.push(found);
	}
	return times;
}

/**
 * Start a local Worker with a late index and measure the time from each capture to its first
 * semantic match. The run deletes every temporary folder at the end, also after a failure.
 * Throws when the Worker, the build or the enrollment fails.
 */
export async function runIndexLag(
	options: IndexLagOptions = {},
): Promise<(number | null)[]> {
	const progress = options.progress ?? (() => {});
	const work = await mkdtemp(join(tmpdir(), "vw-measure-lag-"));
	let home: IsolatedHome | undefined;
	let worker: LocalWorker | undefined;
	let desk: ConsentDesk | undefined;
	try {
		progress("start local Worker with a late index");
		worker = await startLocalWorker({
			directory: join(work, "worker"),
			indexServeMs: options.indexServeMs ?? INDEX_SERVE_MS,
		});
		desk = await openConsentDesk(worker);
		const bundles = await buildHostBundles("claude", join(work, "bundles"));
		home = await createIsolatedHome("lag");
		const outcome = await enrollRepository({
			isolated: home,
			project: "alpha",
			programPath: bundles.cli,
			worker,
			desk,
		});
		if (!outcome.enrolled) throw new Error("Enrollment failed.");
		progress("capture and recall");
		return await measureCaptures(
			worker,
			await bindingToken(home.memoryHome),
			options.limitMs ?? INDEX_LAG_GOAL_MS,
		);
	} finally {
		await desk?.close();
		await worker?.stop();
		if (home) await removeHome(home);
		await rm(work, { recursive: true, force: true });
	}
}

/** Markdown table of the times, with one row per capture. */
export function indexLagTable(times: readonly (number | null)[]): string {
	return [
		"| Capture | Time to the first semantic match (ms) |",
		"|---|---|",
		...times.map(
			(time, index) =>
				`| ${index + 1} | ${time === null ? "no match in the limit" : Math.round(time)} |`,
		),
	].join("\n");
}
