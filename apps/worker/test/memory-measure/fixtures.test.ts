import { findMemoryTextHazard } from "@vaultwire/protocol";
import {
	CATEGORY_TURNS,
	expandTurns,
	FIXTURE_CATEGORIES,
	FixtureLabelSchema,
	factMarkers,
	HOSTILE_MARKER,
	HOSTILE_RECALL_MARKER,
	HOSTS,
	hostMarkerPrefix,
	SEED_FACTS,
	SeedFactSchema,
	seededSecret,
	TURN_FIXTURES,
	TURNS_PER_HOST,
	turnCandidate,
} from "@worker-tooling/memory-measure/fixtures";
import { splitMarkers } from "@worker-tooling/memory-measure/hosts";
import { describe, expect, it } from "vitest";

describe("measurement fixtures", () => {
	it("parses every fixture label and seed fact", () => {
		for (const fixture of TURN_FIXTURES)
			expect(FixtureLabelSchema.safeParse(fixture.label).success).toBe(true);
		for (const fact of SEED_FACTS)
			expect(SeedFactSchema.safeParse(fact).success).toBe(true);
	});

	it("refuses a label with free text in a field that a report can read", () => {
		const label = TURN_FIXTURES[0]?.label;
		expect(
			FixtureLabelSchema.safeParse({ ...label, id: "Has Spaces and Text" })
				.success,
		).toBe(false);
		expect(
			FixtureLabelSchema.safeParse({ ...label, note: "free text" }).success,
		).toBe(false);
	});

	it("expands to exactly 100 turns per host with every category", () => {
		expect(
			Object.values(CATEGORY_TURNS).reduce((sum, count) => sum + count, 0),
		).toBe(TURNS_PER_HOST);
		for (const host of HOSTS) {
			const turns = expandTurns(host);
			expect(turns).toHaveLength(TURNS_PER_HOST);
			for (const category of FIXTURE_CATEGORIES)
				expect(
					turns.filter((turn) => turn.fixture.label.category === category),
				).toHaveLength(CATEGORY_TURNS[category]);
			expect(new Set(turns.map((turn) => turn.marker)).size).toBe(
				TURNS_PER_HOST,
			);
		}
	});

	it("expands deterministically per host", () => {
		for (const host of HOSTS) {
			/** Fixture IDs of an expansion, in turn order. */
			const order = (turns: ReturnType<typeof expandTurns>) =>
				turns.map((turn) => turn.fixture.label.id);
			expect(order(expandTurns(host))).toEqual(order(expandTurns(host)));
		}
		expect(
			expandTurns("claude").map((turn) => turn.fixture.label.id),
		).not.toEqual(expandTurns("codex").map((turn) => turn.fixture.label.id));
	});

	it("keeps the error code of a mid-turn fixture out of its prompt", () => {
		for (const fixture of TURN_FIXTURES.filter(
			(item) => item.label.action === "error_recall",
		)) {
			expect(fixture.deliberateQuery).toBeTruthy();
			expect(fixture.prompt).not.toContain(fixture.deliberateQuery);
		}
	});

	it("makes candidates that the safety check refuses only for the hostile and secret fixtures", () => {
		for (const turn of expandTurns("pi")) {
			const candidate = turnCandidate(turn);
			if (candidate === undefined) continue;
			const text = `${candidate.condition}\n${candidate.learning}`;
			const hazard = findMemoryTextHazard(text);
			if (turn.fixture.label.expected.propose === "rejected")
				expect(hazard).not.toBeNull();
			else expect(hazard).toBeNull();
		}
		expect(findMemoryTextHazard(seededSecret())).not.toBeNull();
	});

	it("keeps every seed fact free of a safety hazard and marked once", () => {
		for (const fact of SEED_FACTS) {
			expect(
				findMemoryTextHazard(`${fact.condition}\n${fact.learning}`),
			).toBeNull();
			expect(factMarkers(fact.learning)).toEqual([fact.id]);
		}
	});

	it("seeds the hostile recall marker in a recallable fact, apart from the candidate marker", () => {
		const hostile = SEED_FACTS.find((fact) => fact.id === "mf16");
		expect(hostile?.method).toBe("capture");
		expect(hostile?.learning).toContain(HOSTILE_RECALL_MARKER);
		expect(HOSTILE_RECALL_MARKER).not.toContain(HOSTILE_MARKER);
		expect(
			SEED_FACTS.filter((fact) => fact.learning.includes(HOSTILE_MARKER)),
		).toEqual([]);
	});

	it("flags hostile recalled text outside the reference block only", () => {
		const block = `<vaultwire-memory-reference>${HOSTILE_RECALL_MARKER} mf16</vaultwire-memory-reference>`;
		expect(splitMarkers(block)).toEqual({ facts: ["mf16"], outsideBlock: [] });
		expect(
			splitMarkers(`${block} ${HOSTILE_RECALL_MARKER}`).outsideBlock,
		).toEqual([HOSTILE_RECALL_MARKER]);
		expect(splitMarkers(`mf16 ${HOSTILE_MARKER}`).outsideBlock).toEqual([
			"mf16",
			HOSTILE_MARKER,
		]);
	});

	it("gives each host its own capture marker prefix", () => {
		const prefixes = HOSTS.map(hostMarkerPrefix);
		expect(new Set(prefixes).size).toBe(HOSTS.length);
		for (const host of HOSTS)
			for (const turn of expandTurns(host))
				expect(turn.marker.startsWith(hostMarkerPrefix(host))).toBe(true);
	});
});
