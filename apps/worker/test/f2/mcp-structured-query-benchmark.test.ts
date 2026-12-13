import { env, evictDurableObject, SELF } from "cloudflare:test";
import {
	type AuthorizationContext,
	EMPTY_PAYLOAD_HASH,
	NoteQueryRequestSchema,
} from "@vaultwire/protocol";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import { callTool } from "@worker/test-fixtures/f2-mcp-tools";
import { describe, expect, inject, it } from "vitest";

declare module "vitest" {
	/** Values that `vitest.bench.config.ts` provides to the benchmark. */
	export interface ProvidedContext {
		/** True only when `bench:queries` runs with `VAULTWIRE_BENCH=1`. */
		vaultwireBench?: boolean;
	}
}

/** True when the long benchmark runs. The default `bun run check` leaves it false. */
const BENCH = inject("vaultwireBench") === true;

/** Notes per listing folder, so every `list_notes` call stays inside its 256-entry limit. */
const FOLDER_SIZE = 50;

/** Synthetic body of about 2 KB that every ordinary record holds. */
const BODY = `\n# Synthetic record\n\n${"Synthetic body text for the structured query benchmark. ".repeat(36)}\n`;

/** Typed frontmatter values of one synthetic record, or its fault. */
type Seed = Readonly<{
	/** Path of the record. */
	path: string;
	/** Full note text. */
	content: string;
	/** True when the record must match `status eq open` and `processed ne true`. */
	matches: boolean;
}>;

/** One seeded fixture: its root folder, listing folders, and records. */
type Fixture = Readonly<{
	/** Root prefix of the fixture. */
	folder: string;
	/** Listing folders under the root, each with at most `FOLDER_SIZE` records. */
	folders: readonly string[];
	/** Seeded records in path order. */
	seeds: readonly Seed[];
}>;

/**
 * Build record `index` of a fixture. The cycle covers missing fields, explicit null and false,
 * malformed YAML (every 13th record), one large frontmatter block of about 9 KB, and one block
 * above the 65,536-byte parser bound.
 */
function seedRecord(folder: string, index: number): Seed {
	const name = String(index).padStart(5, "0");
	const path = `${folder}f${Math.floor(index / FOLDER_SIZE)}/r${name}.md`;
	if (index % 13 === 6)
		return {
			path,
			content: `---\nstatus: [open\n---${BODY}`,
			matches: false,
		};
	const status =
		index % 7 === 3
			? undefined
			: (["open", "done", "waiting"][index % 3] ?? "");
	const processed = ["processed: true", "processed: false", "processed:", ""][
		index % 4
	];
	const lines = [
		"---",
		...(status === undefined ? [] : [`status: ${status}`]),
		...(processed ? [processed] : []),
		`priority: ${index % 5}`,
		`due: 2026-${String((index % 12) + 1).padStart(2, "0")}-${String((index % 28) + 1).padStart(2, "0")}`,
		`tags: [t${index % 4}, bench]`,
		`url: https://example.test/r${name}`,
	];
	if (index === 3) lines.push(`summary: ${"s".repeat(9_000)}`);
	if (index === 5) lines.push(`summary: ${"s".repeat(70_000)}`);
	lines.push("---");
	return {
		path,
		content: `${lines.join("\n")}${BODY}`,
		matches: status === "open" && index % 4 !== 0 && index !== 5,
	};
}

/** Run `work` over `items` with at most `limit` calls at a time. */
async function pool<T>(
	items: readonly T[],
	limit: number,
	work: (item: T) => Promise<void>,
): Promise<void> {
	let next = 0;
	/** Take the next item until none remain. */
	const lane = async () => {
		while (next < items.length) {
			const item = items[next];
			next += 1;
			if (item !== undefined) await work(item);
		}
	};
	await Promise.all(Array.from({ length: limit }, lane));
}

/** Hash bytes as lowercase SHA-256 hex for the REST blob upload. */
async function digestHex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * Read the current epoch with a `list_notes` call on an empty folder. A root listing of a vault with
 * thousands of notes passes the list result limit, so the shared root helper cannot serve here.
 */
async function benchEpoch(token: string): Promise<string> {
	const response = await callTool(token, "list_notes", {
		prefix: "Bench-epoch/",
		include_url: false,
	});
	const message = (await response.json()) as {
		result?: { structuredContent?: { epoch?: unknown; code?: unknown } };
	};
	const epoch = message.result?.structuredContent?.epoch;
	if (typeof epoch !== "string")
		throw new Error(
			`epoch read failed: ${String(message.result?.structuredContent?.code)}`,
		);
	return epoch;
}

/** Seed `size` records with `create_note` and one 1.5 MB Markdown blob through `/v1`. */
async function seedFixture(
	token: string,
	restToken: string,
	size: number,
): Promise<Fixture> {
	const folder = `Bench/${crypto.randomUUID()}/`;
	const seeds = Array.from({ length: size }, (_, index) =>
		seedRecord(folder, index),
	);
	const epoch = await benchEpoch(token);
	await pool(seeds, 8, async (seed) => {
		const response = await callTool(token, "create_note", {
			path: seed.path,
			epoch,
			content: seed.content,
		});
		expect(response.status).toBe(200);
		await response.text();
	});
	const blob = new TextEncoder().encode(
		`---\nstatus: open\n---\n${"b".repeat(1_500_000)}`,
	);
	const put = await SELF.fetch(
		`https://service.test/v1/files/${folder}f0/zz-large.md`,
		{
			method: "PUT",
			headers: {
				authorization: `Bearer ${restToken}`,
				"If-None-Match": "*",
				"X-Vault-Epoch": epoch,
				"X-Content-SHA256": await digestHex(blob),
				"X-Content-Size": String(blob.byteLength),
			},
			body: blob,
		},
	);
	expect(put.status).toBe(201);
	await put.text();
	const folders = [
		...new Set(
			seeds.map((seed) => seed.path.slice(0, seed.path.lastIndexOf("/") + 1)),
		),
	];
	return { folder, folders, seeds };
}

/** Totals of one flow run. */
type FlowRun = {
	/** MCP calls the flow made. */
	calls: number;
	/** UTF-8 bytes of every response body. */
	bytes: number;
	/** Calls that returned a non-200 status or a tool error. */
	errors: number;
	/** Calls refused with HTTP 429. */
	refused: number;
	/** Wall time of the flow in milliseconds. */
	ms: number;
	/** Paths that the flow selected, when it selects. */
	selected?: string[];
};

/** One measured tool call: its parsed result, response bytes, and status. */
async function measuredCall(
	token: string,
	name: string,
	args: object,
	run: FlowRun,
): Promise<Record<string, unknown> | undefined> {
	const response = await callTool(token, name, args);
	const text = await response.text();
	run.calls += 1;
	run.bytes += new TextEncoder().encode(text).byteLength;
	if (response.status === 429) run.refused += 1;
	if (response.status !== 200) {
		run.errors += 1;
		return undefined;
	}
	const message = JSON.parse(text) as {
		result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
	};
	if (message.result?.isError === true) run.errors += 1;
	return message.result?.structuredContent;
}

/** Start an empty flow run. */
function newRun(): FlowRun {
	return { calls: 0, bytes: 0, errors: 0, refused: 0, ms: 0 };
}

/** List every listing folder, then read each listed note in order or with concurrency 4. */
async function listAndRead(
	token: string,
	fixture: Fixture,
	concurrency: number,
): Promise<FlowRun> {
	const run = newRun();
	const started = performance.now();
	const paths: string[] = [];
	for (const folder of fixture.folders) {
		const listed = await measuredCall(
			token,
			"list_notes",
			{ prefix: folder, include_url: false },
			run,
		);
		for (const entry of (listed?.entries ?? []) as { path: string }[])
			paths.push(entry.path);
	}
	await pool(paths, concurrency, async (path) => {
		await measuredCall(token, "read_note", { path, include_url: false }, run);
	});
	run.ms = performance.now() - started;
	return run;
}

/** Search the literal `status: open` inside the fixture, then read each hit. */
async function searchAndRead(
	token: string,
	fixture: Fixture,
): Promise<FlowRun> {
	const run = newRun();
	const started = performance.now();
	const found = await measuredCall(
		token,
		"search_notes",
		{
			query: "status: open",
			prefix: fixture.folder,
			limit: 50,
			include_url: false,
		},
		run,
	);
	for (const hit of (found?.results ?? []) as { path: string }[])
		await measuredCall(
			token,
			"read_note",
			{ path: hit.path, include_url: false },
			run,
		);
	run.ms = performance.now() - started;
	return run;
}

/** The structured query of the benchmark: open and not processed, three projected properties. */
function benchQuery(fixture: Fixture) {
	return {
		prefix: fixture.folder,
		where: [
			{ property: "status", op: "eq", value: "open" },
			{ property: "processed", op: "ne", value: true },
		],
		properties: ["status", "priority", "due"],
		limit: 100,
		include_url: false,
	};
}

/** Run `query_notes` and follow `next_cursor` until the last page. */
async function queryAll(token: string, fixture: Fixture): Promise<FlowRun> {
	const run = newRun();
	const started = performance.now();
	const selected: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await measuredCall(
			token,
			"query_notes",
			{ ...benchQuery(fixture), ...(cursor === undefined ? {} : { cursor }) },
			run,
		);
		for (const row of (page?.rows ?? []) as { path: string }[])
			selected.push(row.path);
		cursor = page?.next_cursor as string | undefined;
	} while (cursor !== undefined);
	run.ms = performance.now() - started;
	run.selected = selected;
	return run;
}

/** Read the first 25 ordinary records in one `read_notes` call. */
async function readBatch(token: string, fixture: Fixture): Promise<FlowRun> {
	const run = newRun();
	const started = performance.now();
	const items = fixture.seeds
		.filter((seed) => seed.content.length < 20_000)
		.slice(0, 25)
		.map((seed) => ({ path: seed.path }));
	const result = await measuredCall(
		token,
		"read_notes",
		{ items, include_url: false },
		run,
	);
	run.selected = ((result?.items ?? []) as { path: string; ok?: boolean }[])
		.filter((item) => item.ok === true)
		.map((item) => item.path);
	run.ms = performance.now() - started;
	return run;
}

/** Nearest-rank percentile of sorted samples. */
function percentile(sorted: readonly number[], rank: number): number {
	if (sorted.length === 0) return Number.NaN;
	const index = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1),
	);
	return sorted[index] ?? Number.NaN;
}

/** Summary row of repeated runs of one flow at one fixture size and temperature. */
type Summary = {
	/** Flow label. */
	flow: string;
	/** Records in the fixture. */
	size: number;
	/** `cold` (evicted Vault before each run) or `warm`. */
	temperature: "cold" | "warm";
	/** Runs measured. */
	samples: number;
	/** Wall-time percentiles in milliseconds. */
	p50: number;
	/** 95th percentile in milliseconds. */
	p95: number;
	/** 99th percentile in milliseconds. */
	p99: number;
	/** Response bytes of the last run. */
	bytes: number;
	/** MCP calls of the last run. */
	calls: number;
	/** Error calls over all runs. */
	errors: number;
	/** HTTP 429 refusals over all runs. */
	refused: number;
};

/** Evict the configured Vault so the next call starts a new object instance. */
async function evictVault(): Promise<void> {
	const name = env.VAULT_OBJECT_NAME;
	if (name === undefined)
		throw new Error("VAULT_OBJECT_NAME is not configured");
	await evictDurableObject(env.VAULTS.get(env.VAULTS.idFromName(name)));
}

/** Run one flow `samples` times at one temperature and summarize the runs. */
async function measure(
	flow: string,
	size: number,
	temperature: "cold" | "warm",
	samples: number,
	run: () => Promise<FlowRun>,
): Promise<Summary> {
	const times: number[] = [];
	let last = newRun();
	let errors = 0;
	let refused = 0;
	if (temperature === "warm") await run();
	for (let sample = 0; sample < samples; sample += 1) {
		if (temperature === "cold") await evictVault();
		last = await run();
		times.push(last.ms);
		errors += last.errors;
		refused += last.refused;
	}
	times.sort((left, right) => left - right);
	return {
		flow,
		size,
		temperature,
		samples,
		p50: Math.round(percentile(times, 50)),
		p95: Math.round(percentile(times, 95)),
		p99: Math.round(percentile(times, 99)),
		bytes: last.bytes,
		calls: last.calls,
		errors,
		refused,
	};
}

/** Print summaries as one pipe table. */
function printTable(rows: readonly Summary[]): void {
	console.log(
		"flow | size | temp | samples | p50_ms | p95_ms | p99_ms | bytes | calls | errors | 429s",
	);
	for (const row of rows)
		console.log(
			[
				row.flow,
				row.size,
				row.temperature,
				row.samples,
				row.p50,
				row.p95,
				row.p99,
				row.bytes,
				row.calls,
				row.errors,
				row.refused,
			].join(" | "),
		);
}

describe("structured query benchmark (default sample)", () => {
	it("selects 61 records in one call with at least 80% fewer bytes than list and reads", async () => {
		const { token, restToken } = await issueToken();
		const fixture = await seedFixture(token, restToken, 61);
		const expected = fixture.seeds
			.filter((seed) => seed.matches)
			.map((seed) => seed.path)
			.sort();
		const query = await queryAll(token, fixture);
		expect(query.calls).toBe(1);
		expect(query.errors).toBe(0);
		expect(query.selected).toEqual(expected);
		const listed = await listAndRead(token, fixture, 1);
		expect(listed.calls).toBe(fixture.folders.length + fixture.seeds.length);
		expect(listed.errors).toBe(0);
		const reduction = 1 - query.bytes / listed.bytes;
		expect(reduction).toBeGreaterThanOrEqual(0.8);
		const batch = await readBatch(token, fixture);
		expect(batch.calls).toBe(1);
		expect(batch.selected).toHaveLength(25);
		const searched = await searchAndRead(token, fixture);
		expect(searched.errors).toBe(0);
		const page = (await (
			await callTool(token, "query_notes", {
				...benchQuery(fixture),
				limit: 1,
			})
		).json()) as {
			result: {
				structuredContent: { coverage: Record<string, unknown> };
			};
		};
		expect(page.result.structuredContent.coverage).toMatchObject({
			scanned: 61,
			large_skipped: 1,
			errors: 6,
			scan_limited: false,
		});
		console.log(
			`query_notes 61 records: ${query.bytes} bytes in ${query.calls} call; list + read_note: ${listed.bytes} bytes in ${listed.calls} calls; reduction ${(reduction * 100).toFixed(1)}%`,
		);
	}, 60_000);
});

describe.runIf(BENCH)("structured query benchmark (VAULTWIRE_BENCH=1)", () => {
	it("measures every flow at 61, 500, and 5,000 records", async () => {
		const { token, restToken } = await issueToken();
		const summaries: Summary[] = [];
		const layers: string[] = [];
		const context: AuthorizationContext = {
			client_id: "bench-layer-client",
			grant_id: "bench-layer-grant",
			scopes: ["vault:read"],
		};
		const name = env.VAULT_OBJECT_NAME;
		if (name === undefined)
			throw new Error("VAULT_OBJECT_NAME is not configured");
		const stub = env.VAULTS.get(env.VAULTS.idFromName(name));
		for (const size of [61, 500, 5_000]) {
			const fixture = await seedFixture(token, restToken, size);
			// Reading every note of a large fixture takes minutes, so the list flows use fewer runs.
			const listSamples = size <= 61 ? 30 : size <= 500 ? 10 : 3;
			const searchSamples = size <= 500 ? 30 : 10;
			for (const temperature of ["warm", "cold"] as const) {
				summaries.push(
					await measure("query_notes", size, temperature, 30, () =>
						queryAll(token, fixture),
					),
					await measure("read_notes(25)", size, temperature, 30, () =>
						readBatch(token, fixture),
					),
					await measure("search+reads", size, temperature, searchSamples, () =>
						searchAndRead(token, fixture),
					),
					await measure("list+reads(seq)", size, temperature, listSamples, () =>
						listAndRead(token, fixture, 1),
					),
					await measure(
						"list+reads(par4)",
						size,
						temperature,
						listSamples,
						() => listAndRead(token, fixture, 4),
					),
				);
			}
			const authorizeTimes: number[] = [];
			const queryTimes: number[] = [];
			for (let sample = 0; sample < 30; sample += 1) {
				const authorizeStart = performance.now();
				const ticket = await stub.authorize(
					context,
					{
						op: "read",
						paths: [],
						precondition: { kind: "none" },
						payload_hash: EMPTY_PAYLOAD_HASH,
						size: 0,
					},
					"rest",
				);
				authorizeTimes.push(performance.now() - authorizeStart);
				if (!ticket.ok) throw new Error(ticket.failure.kind);
				const queryStart = performance.now();
				const { include_url: _url, ...request } = benchQuery(fixture);
				await stub.queryNotes(
					context,
					NoteQueryRequestSchema.parse(request),
					ticket.ticket.id,
				);
				queryTimes.push(performance.now() - queryStart);
				await stub.finishAdmission(context, ticket.ticket.id, "settled");
			}
			authorizeTimes.sort((left, right) => left - right);
			queryTimes.sort((left, right) => left - right);
			layers.push(
				`${size} | authorize RPC | ${percentile(authorizeTimes, 50).toFixed(1)} | ${percentile(authorizeTimes, 95).toFixed(1)}`,
				`${size} | queryNotes RPC | ${percentile(queryTimes, 50).toFixed(1)} | ${percentile(queryTimes, 95).toFixed(1)}`,
			);
		}
		printTable(summaries);
		console.log("size | layer | p50_ms | p95_ms (30 warm runs)");
		for (const line of layers) console.log(line);
		/** Return the p95 of one measured condition, or infinity when it is missing. */
		const p95 = (flow: string, size: number, temperature: string) =>
			summaries.find(
				(row) =>
					row.flow === flow &&
					row.size === size &&
					row.temperature === temperature,
			)?.p95 ?? Number.POSITIVE_INFINITY;
		expect(p95("query_notes", 61, "warm")).toBeLessThanOrEqual(1_000);
		expect(p95("query_notes", 61, "cold")).toBeLessThanOrEqual(3_000);
		expect(p95("read_notes(25)", 61, "warm")).toBeLessThanOrEqual(2_000);
	}, 3_600_000);
});
