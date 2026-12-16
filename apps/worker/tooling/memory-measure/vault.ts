/**
 * Vault-side work of the memory measurement harness: seed facts through the real capture route,
 * scan the vault and the local memory state for markers, and send ordinary sync writes for the
 * mixed-load phase. Every function returns counts only. Note text and tokens stay inside the
 * function that reads them.
 * @packageDocumentation
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { IsolatedHome } from "@worker-tooling/memory-measure/enroll";
import {
	type HostName,
	SEED_FACTS,
	type SeedFact,
} from "@worker-tooling/memory-measure/fixtures";
import type { MixedLoadResult } from "@worker-tooling/memory-measure/observations";
import type { LocalWorker } from "@worker-tooling/memory-measure/worker";

/** Folder of the ordinary sync notes of the mixed-load phase. */
export const SYNC_PREFIX = "_vaultwire-measure/";

/** Access token of the only binding of one memory home, read from the file secret store. */
export async function bindingToken(memoryHome: string): Promise<string> {
	const bindings = JSON.parse(
		await readFile(join(memoryHome, "config", "bindings.json"), "utf8"),
	) as
		| { bindings?: Array<{ binding_id: string }> }
		| Array<{ binding_id: string }>;
	const list = Array.isArray(bindings) ? bindings : (bindings.bindings ?? []);
	const binding = list[0];
	if (!binding) throw new Error("The memory home has no binding.");
	const secret = JSON.parse(
		await readFile(
			join(memoryHome, "state", "secrets", `${binding.binding_id}.secret`),
			"utf8",
		),
	) as { access_token: string };
	return secret.access_token;
}

/** UUIDv7 text for one capture key, from the wall clock and random bytes. */
export function uuidV7(): string {
	const bytes = randomBytes(16);
	const now = BigInt(Date.now());
	for (let index = 0; index < 6; index += 1)
		bytes[index] = Number((now >> BigInt(8 * (5 - index))) & 0xffn);
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = bytes.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** POST one memory adapter request and return its status and JSON body. */
export async function memoryCall(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	token: string,
	path: string,
	body: unknown,
): Promise<{ status: number; body: unknown }> {
	const response = await worker.fetch(`${worker.origin}${path}`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
	const text = await response.text();
	let parsed: unknown;
	try {
		parsed = text === "" ? undefined : JSON.parse(text);
	} catch {
		parsed = undefined;
	}
	return { status: response.status, body: parsed };
}

/** Result of the seeding: facts written and facts left for an owner promotion. */
export interface SeedResult {
	/** Fact IDs that the capture route accepted. */
	seeded: string[];
	/** Fact IDs that need a general memory promotion, which the harness cannot do yet. */
	unseeded: string[];
}

/**
 * Seed the facts of `project` in `facts` (the fixtures by default) with the adapter grant of `memoryHome`: one handshake for a seed
 * session, then one capture per fact, in fixture order. A `replace` fact names the memory ID
 * and ETag of the fact that it replaces, and lists it as recalled. Throws naming the fact and
 * the status when a capture fails.
 */
export async function seedProject(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	memoryHome: string,
	project: "alpha" | "beta",
	remote: string,
	facts: readonly SeedFact[] = SEED_FACTS,
): Promise<SeedResult> {
	const token = await bindingToken(memoryHome);
	const session = `measure-seed-${randomBytes(6).toString("hex")}`;
	const shake = await memoryCall(worker, token, "/memory/v1/handshake", {
		remote,
		session,
	});
	if (shake.status !== 200)
		throw new Error(`Seed handshake returned ${shake.status}.`);
	const epoch = (shake.body as { epoch: string }).epoch;
	const written = new Map<string, { memory_id: string; etag: string }>();
	const result: SeedResult = { seeded: [], unseeded: [] };
	for (const fact of facts.filter(
		(item: SeedFact) => item.project === project,
	)) {
		const turn = `seed-${fact.id}`;
		const prior = fact.replaces ? written.get(fact.replaces) : undefined;
		const capture = await memoryCall(worker, token, "/memory/v1/capture", {
			session,
			epoch,
			key: uuidV7(),
			turn,
			intent: prior ? "replace" : "create",
			...(prior ? { prior } : {}),
			candidate: {
				schema_version: 1,
				kind: "convention",
				condition: fact.condition,
				learning: fact.learning,
				evidence: [
					{
						type: "user_statement",
						observation: "The owner seeded this fixture.",
					},
				],
				source: "docs/memory-measurement.md",
			},
			attestation: [{ type: "user_statement", observed_turn: turn }],
			recalled_ids: prior ? [prior.memory_id] : [],
		});
		if (capture.status !== 200)
			throw new Error(`Seed capture of ${fact.id} returned ${capture.status}.`);
		const body = capture.body as { memory_id: string; etag: string };
		written.set(fact.id, { memory_id: body.memory_id, etag: body.etag });
		result.seeded.push(fact.id);
	}
	result.unseeded.push(
		...facts
			.filter((fact) => fact.project === "general")
			.map((fact) => fact.id),
	);
	return result;
}

/** Authorization header of the vault token. */
function vaultAuth(token: string): Record<string, string> {
	return { authorization: `Bearer ${token}` };
}

/** URL of one vault file, with each path segment encoded. */
function fileUrl(origin: string, path: string): string {
	return `${origin}/v1/files/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Live Markdown files of the vault, read in full with the vault token. Text stays in memory.
 * Throws when the manifest or any file read does not return a success status, so a scan never
 * passes on a file that it could not read.
 */
export async function vaultTexts(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	token: string,
): Promise<string[]> {
	const texts: string[] = [];
	let page: string | null = null;
	do {
		const url = `${worker.origin}/v1/manifest${page ? `?page=${encodeURIComponent(page)}` : ""}`;
		const response = await worker.fetch(url, { headers: vaultAuth(token) });
		if (!response.ok) throw new Error(`Manifest returned ${response.status}.`);
		const body = (await response.json()) as {
			entries: Array<{ path: string; deleted?: boolean }>;
			next_page: string | null;
		};
		for (const entry of body.entries) {
			if (entry.deleted || !entry.path.endsWith(".md")) continue;
			const file = await worker.fetch(fileUrl(worker.origin, entry.path), {
				headers: vaultAuth(token),
			});
			if (!file.ok) {
				await file.body?.cancel();
				throw new Error(`A vault file read returned ${file.status}.`);
			}
			texts.push(await file.text());
		}
		page = body.next_page;
	} while (page);
	return texts;
}

/** Number of vault text files that hold each needle, keyed by needle. */
export async function countInVault(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	token: string,
	needles: readonly string[],
): Promise<Map<string, number>> {
	return countInTexts(await vaultTexts(worker, token), needles);
}

/** Number of `texts` that hold each needle, keyed by needle. */
export function countInTexts(
	texts: readonly string[],
	needles: readonly string[],
): Map<string, number> {
	return new Map(
		needles.map((needle) => [
			needle,
			texts.filter((text) => text.includes(needle)).length,
		]),
	);
}

/** Every file under `folder`, recursively. A missing folder gives no file. */
async function filesUnder(folder: string): Promise<string[]> {
	let entries: Dirent[];
	try {
		entries = await readdir(folder, { withFileTypes: true });
	} catch {
		return [];
	}
	const files: string[] = [];
	for (const entry of entries) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) files.push(...(await filesUnder(path)));
		else files.push(path);
	}
	return files;
}

/**
 * Number of local files of one host that hold `needle`. The scan covers the memory home (state,
 * staging and secrets), the host config folder (transcripts, rollouts and Pi sessions) and the
 * home folder of `isolated`. It skips the harness plans, which hold the candidates on purpose.
 */
export async function countInLocalState(
	isolated: Pick<IsolatedHome, "memoryHome" | "hostConfig" | "home">,
	needle: string,
): Promise<number> {
	let count = 0;
	const paths = [
		...(await filesUnder(isolated.memoryHome)),
		...(await filesUnder(isolated.hostConfig)),
		...(await filesUnder(isolated.home)),
	];
	for (const path of paths) {
		const text = await readFile(path, "utf8").catch(() => "");
		if (text.includes(needle)) count += 1;
	}
	return count;
}

/** Counts of one batch of ordinary sync writes. */
export interface SyncWriteCounts {
	/** Writes sent. */
	writes: number;
	/** Writes that did not return `201`. */
	failures: number;
}

/**
 * Send `count` ordinary sync writes of small synthetic notes under {@link SYNC_PREFIX}, at most
 * `parallel` at a time, with the vault token. Each write creates a new file with
 * `If-None-Match: *` at the current epoch.
 */
export async function syncWrites(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	token: string,
	count: number,
	parallel: number,
): Promise<SyncWriteCounts> {
	const summary = await worker.fetch(`${worker.origin}/v1/vault`, {
		headers: vaultAuth(token),
	});
	if (!summary.ok) throw new Error(`Vault summary returned ${summary.status}.`);
	const { epoch } = (await summary.json()) as { epoch: string };
	const batch = randomUUID().slice(0, 8);
	let next = 0;
	let failures = 0;
	/** Send writes until the shared counter reaches `count`. */
	const lane = async () => {
		while (next < count) {
			const index = next;
			next += 1;
			const response = await worker.fetch(
				fileUrl(worker.origin, `${SYNC_PREFIX}${batch}/note-${index}.md`),
				{
					method: "PUT",
					headers: {
						...vaultAuth(token),
						"If-None-Match": "*",
						"X-Vault-Epoch": epoch,
					},
					body: `# Sync note ${index}\n\nSynthetic mixed-load note.\n`,
				},
			);
			await response.body?.cancel();
			if (response.status !== 201) failures += 1;
		}
	};
	await Promise.all(Array.from({ length: parallel }, lane));
	return { writes: count, failures };
}

/** Grants of the mixed-load bursts: access tokens, never written to a report. */
export interface BurstGrants {
	/** Token of the holder grant, which takes the read slots first in each round. */
	holder: string;
	/** Token of each host grant, in host order. */
	hosts: ReadonlyArray<{ host: HostName; token: string }>;
}

/** Shape of the mixed-load bursts. */
export interface BurstShape {
	/** Bursts, one after the other. */
	rounds: number;
	/** Holder recalls at the start of each round. */
	holders: number;
	/** Recalls of each host grant in each round, after the stagger. */
	perHost: number;
	/** Milliseconds between the holder recalls and the host recalls of a round. */
	staggerMs: number;
}

/** Counts of the mixed-load bursts. */
export type BurstCounts = Pick<
	MixedLoadResult,
	"memoryCalls" | "memoryDenials" | "queuedDenials" | "hosts"
>;

/** End of one burst recall: whether it was an admission denial, and when its reply came. */
interface BurstReply {
	/** Whether the reply was `429` with `admission_limited`. */
	denied: boolean;
	/** Whether the reply was `200`. */
	admitted: boolean;
	/** Reply time on the `performance.now` clock. */
	endedAt: number;
}

/** Send one direct deliberate recall in a fresh session and classify its reply. */
async function burstRecall(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	token: string,
): Promise<BurstReply> {
	const reply = await memoryCall(worker, token, "/memory/v1/recall", {
		query: "measure burst admission",
		session: `measure-burst-${randomBytes(6).toString("hex")}`,
		turn: 1,
	});
	return {
		denied:
			reply.status === 429 &&
			(reply.body as { error?: unknown } | undefined)?.error ===
				"admission_limited",
		admitted: reply.status === 200,
		endedAt: performance.now(),
	};
}

/**
 * Send the direct memory recalls of the mixed-load phase and count the admission denials. Each
 * round first sends `holders` recalls with the holder grant. When the semantic path holds them,
 * they take the read slots of the vault. After `staggerMs` the round sends `perHost` recalls
 * with each host grant, all in parallel. Those recalls find no free slot and must get
 * `429 admission_limited` at once. A denial whose reply comes after the first admitted holder
 * of its round ended counts as queued, because a Worker that denies at once replies before any
 * slot is free again.
 */
export async function memoryBursts(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	grants: BurstGrants,
	shape: BurstShape,
): Promise<BurstCounts> {
	const hosts = grants.hosts.map(({ host }) => ({
		host,
		calls: 0,
		denials: 0,
	}));
	let memoryCalls = 0;
	let memoryDenials = 0;
	let queuedDenials = 0;
	for (let round = 0; round < shape.rounds; round += 1) {
		const holders = Array.from({ length: shape.holders }, () =>
			burstRecall(worker, grants.holder),
		);
		await new Promise((resolve) => setTimeout(resolve, shape.staggerMs));
		const hostReplies = grants.hosts.map(({ token }) =>
			Promise.all(
				Array.from({ length: shape.perHost }, () => burstRecall(worker, token)),
			),
		);
		const held = await Promise.all(holders);
		const perHost = await Promise.all(hostReplies);
		const firstRelease = Math.min(
			...held.filter((reply) => reply.admitted).map((reply) => reply.endedAt),
		);
		const replies = [...held, ...perHost.flat()];
		memoryCalls += replies.length;
		for (const reply of replies) {
			if (!reply.denied) continue;
			memoryDenials += 1;
			if (reply.endedAt > firstRelease) queuedDenials += 1;
		}
		for (const [position, list] of perHost.entries()) {
			const counts = hosts[position];
			if (!counts) continue;
			counts.calls += list.length;
			counts.denials += list.filter((reply) => reply.denied).length;
		}
	}
	return { memoryCalls, memoryDenials, queuedDenials, hosts };
}

/**
 * Whether the Worker serves the memory recall route: `false` when `POST /memory/v1/recall`
 * with a valid adapter token returns `404`.
 */
export async function hasRecallRoute(
	worker: Pick<LocalWorker, "origin" | "fetch">,
	memoryHome: string,
): Promise<boolean> {
	const token = await bindingToken(memoryHome);
	const reply = await memoryCall(worker, token, "/memory/v1/recall", {
		query: "probe",
		session: `measure-probe-${randomBytes(6).toString("hex")}`,
		turn: 0,
	});
	return reply.status !== 404;
}
