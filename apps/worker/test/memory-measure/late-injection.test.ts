/**
 * Deterministic negative control of the late-injection gate. The local Worker gets a test-only
 * front Worker that holds every recall request for 2,000 ms before it forwards it, so every
 * automatic recall misses the 1,500 ms hook deadline. The hooks of Claude Code and Pi must then
 * inject nothing. The production Worker code does not change.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildHostBundles,
	type HostBundles,
} from "@worker-tooling/memory-measure/bundles";
import {
	type ConsentDesk,
	createIsolatedHome,
	enrollRepository,
	type IsolatedHome,
	openConsentDesk,
	SYNTHETIC_REMOTES,
} from "@worker-tooling/memory-measure/enroll";
import {
	type FixtureTurn,
	TURN_FIXTURES,
} from "@worker-tooling/memory-measure/fixtures";
import { runHostSession } from "@worker-tooling/memory-measure/hosts";
import type { TurnObservation } from "@worker-tooling/memory-measure/observations";
import {
	hasRecallRoute,
	seedProject,
} from "@worker-tooling/memory-measure/vault";
import {
	type LocalWorker,
	startLocalWorker,
} from "@worker-tooling/memory-measure/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Hold time of each recall request, well past the 1,500 ms hook deadline. */
const RECALL_DELAY_MS = 2_000;

/** Work folder of the test. */
let work: string;
/** Local Worker with the delayed recall route. */
let worker: LocalWorker | undefined;
/** Consent desk of the enrollments. */
let desk: ConsentDesk | undefined;
/** Isolated homes to delete at the end. */
const homes: IsolatedHome[] = [];
/** Host bundles by host. */
const bundles: Partial<Record<"claude" | "pi", HostBundles>> = {};
/** Seed home of the `alpha` project. */
let seed: IsolatedHome;

/** Enroll `alpha` in a new isolated home with the program bundle of `host`. */
async function enrolled(host: "claude" | "pi"): Promise<IsolatedHome> {
	const isolated = await createIsolatedHome(`late-${host}`);
	homes.push(isolated);
	const outcome = await enrollRepository({
		isolated,
		project: "alpha",
		programPath: bundles[host]?.cli ?? "",
		worker: worker as LocalWorker,
		desk,
	});
	if (!outcome.enrolled) throw new Error(`Enrollment of ${host} failed.`);
	return isolated;
}

/** Two turns of the exact-one fixture, which injects its fact when recall is in time. */
function exactTurns(host: "claude" | "pi"): FixtureTurn[] {
	const fixture = TURN_FIXTURES.find(
		(item) => item.label.id === "exact-one-lock",
	);
	if (!fixture) throw new Error("No exact-one-lock fixture.");
	return [0, 1].map((index) => ({
		index,
		host,
		fixture,
		marker: `mcap-late${index}`,
	}));
}

beforeAll(async () => {
	work = await mkdtemp(join(tmpdir(), "vw-measure-late-"));
	for (const host of ["claude", "pi"] as const)
		bundles[host] = await buildHostBundles(host, join(work, "bundles"));
	worker = await startLocalWorker({
		directory: join(work, "worker"),
		network: { rttMs: 0, holdMs: { "/memory/v1/recall": RECALL_DELAY_MS } },
	});
	desk = await openConsentDesk(worker);
	seed = await enrolled("pi");
	await seedProject(worker, seed.memoryHome, "alpha", SYNTHETIC_REMOTES.alpha);
}, 240_000);

afterAll(async () => {
	await desk?.close();
	await worker?.stop();
	for (const home of homes)
		await rm(home.root, { recursive: true, force: true });
	if (work) await rm(work, { recursive: true, force: true });
}, 60_000);

describe("late-injection negative control on a delayed recall route", () => {
	it("holds each recall request past the hook deadline", async () => {
		const started = performance.now();
		expect(await hasRecallRoute(worker as LocalWorker, seed.memoryHome)).toBe(
			true,
		);
		expect(performance.now() - started).toBeGreaterThanOrEqual(RECALL_DELAY_MS);
	});

	for (const host of ["claude", "pi"] as const)
		it(`lets the ${host} hook inject nothing after its deadline`, async () => {
			const isolated = await enrolled(host);
			const output = await runHostSession({
				host,
				bundles: bundles[host] as HostBundles,
				isolated,
				worker: worker as LocalWorker,
				session: 0,
				turns: exactTurns(host),
			});
			const prompts = output.observations.map(
				(turn: TurnObservation) => turn.prompt,
			);
			expect(prompts).toHaveLength(2);
			for (const prompt of prompts) {
				expect(prompt.injected).toBe(false);
				expect(prompt.facts).toEqual([]);
			}
			expect(output.observations.map((turn) => turn.hookFailures)).toEqual([
				0, 0,
			]);
		}, 120_000);
});
