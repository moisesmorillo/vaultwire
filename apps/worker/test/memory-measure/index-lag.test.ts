/**
 * Time from a capture to its first semantic match, when the index serves no vector during the
 * run. Only the local vectors of the Vault can meet the goal.
 */
import {
	INDEX_LAG_GOAL_MS,
	indexLagTable,
	runIndexLag,
} from "@worker-tooling/memory-measure/index-lag";
import { describe, expect, it } from "vitest";

describe("time from a capture to its first semantic match", () => {
	it("meets the goal for each capture while the index serves nothing", async () => {
		const times = await runIndexLag();
		expect(times).toHaveLength(3);
		for (const time of times) {
			expect(time).not.toBeNull();
			expect(time).toBeLessThanOrEqual(INDEX_LAG_GOAL_MS);
		}
	}, 120_000);

	it("shows a capture without a match in the table", () => {
		expect(indexLagTable([1234.4, null])).toContain(
			"| 1 | 1234 |\n| 2 | no match in the limit |",
		);
	});
});
