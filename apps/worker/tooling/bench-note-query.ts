import { NoteQueryRequestSchema } from "@vaultwire/protocol";
import {
	compareQueryPositions,
	matchesPredicate,
	type QueryPosition,
	readFrontmatter,
	sortKeyOf,
} from "@worker/application/note-query";

/**
 * Bun microbenchmark of the pure `query_notes` steps: YAML frontmatter parsing, predicate
 * evaluation, sorting, and page serialization. It uses synthetic frontmatter only and prints one
 * pipe table. `bench:queries` runs it after the workerd benchmark.
 */

/** Fixture sizes in records. */
const SIZES = [61, 500, 5_000];

/** Timed repetitions per step and size; the table reports their median. */
const REPEATS = 15;

/** Build the synthetic frontmatter head of record `index`. */
function head(index: number): string {
	return [
		"---",
		`status: ${["open", "done", "waiting"][index % 3]}`,
		["processed: true", "processed: false", "processed:", ""][index % 4],
		`priority: ${index % 5}`,
		`due: 2026-${String((index % 12) + 1).padStart(2, "0")}-01`,
		`tags: [t${index % 4}, bench]`,
		`url: https://example.test/r${index}`,
		"---",
		"",
	].join("\n");
}

/** Return the median duration in milliseconds of `REPEATS` runs of `work`. */
function median(work: () => void): number {
	const times: number[] = [];
	for (let repeat = 0; repeat < REPEATS; repeat += 1) {
		const started = performance.now();
		work();
		times.push(performance.now() - started);
	}
	times.sort((left, right) => left - right);
	return times[Math.floor(times.length / 2)] ?? Number.NaN;
}

/** The benchmark query of the workerd benchmark. */
const request = NoteQueryRequestSchema.parse({
	where: [
		{ property: "status", op: "eq", value: "open" },
		{ property: "processed", op: "ne", value: true },
	],
	properties: ["status", "priority", "due"],
	sort: [{ property: "priority" }, { property: "due", direction: "desc" }],
	limit: 100,
});

console.log("size | step | median_ms | per_record_us");
for (const size of SIZES) {
	const heads = Array.from({ length: size }, (_, index) => head(index));
	const parsed = heads.map((text) => readFrontmatter(text, false));
	const views = parsed.map((read, index) => ({
		path: `Bench/r${String(index).padStart(5, "0")}.md`,
		size: 2_000,
		updated_at: index,
		properties: read.kind === "properties" ? read.properties : new Map(),
	}));
	const directions = request.sort.map((key) => key.direction);
	/** Sort positions of every record for the sort step. */
	const positions: QueryPosition[] = views.map((view) => ({
		path: view.path,
		keys: request.sort.map((key) =>
			sortKeyOf(
				view.properties.has(key.property ?? "")
					? {
							present: true,
							value: view.properties.get(key.property ?? "") ?? null,
						}
					: { present: false },
			),
		),
	}));
	const rows = views.slice(0, 100).map((view) => ({
		path: view.path,
		etag: `"${"e".repeat(32)}.1"`,
		size: view.size,
		updated_at: view.updated_at,
		properties: Object.fromEntries(view.properties),
	}));
	const steps: [string, () => void][] = [
		[
			"yaml parse",
			() => {
				for (const text of heads) readFrontmatter(text, false);
			},
		],
		[
			"predicates",
			() => {
				for (const view of views)
					request.where.every((predicate) => matchesPredicate(view, predicate));
			},
		],
		[
			"sort",
			() =>
				[...positions].sort((left, right) =>
					compareQueryPositions(left, right, directions),
				),
		],
		["serialize page", () => JSON.stringify(rows)],
	];
	for (const [step, work] of steps) {
		const ms = median(work);
		console.log(
			`${size} | ${step} | ${ms.toFixed(3)} | ${((ms * 1_000) / size).toFixed(2)}`,
		);
	}
}
