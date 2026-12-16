import {
	noteFeatures,
	supportsWorkRecall,
} from "@memory-core/service-features";
import { enrolledService } from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

describe("service features", () => {
	it("knows a feature only from the last reply of the same origin", async () => {
		const { runtime } = await enrolledService({});
		const origin = "https://memory.example";
		expect(supportsWorkRecall(runtime, origin)).toBe(false);
		noteFeatures(runtime, origin, "other, work-recall");
		expect(supportsWorkRecall(runtime, origin)).toBe(true);
		expect(supportsWorkRecall(runtime, "https://other.example")).toBe(false);
		noteFeatures(runtime, origin, "work-recall-2");
		expect(supportsWorkRecall(runtime, origin)).toBe(false);
		noteFeatures(runtime, origin, "work-recall");
		noteFeatures(runtime, origin, null);
		expect(supportsWorkRecall(runtime, origin)).toBe(false);
	});
});
