import { MemoryCaptureRequestSchema } from "@protocol/schemas/memory-capture";
import { describe, expect, it } from "vitest";

/** Fixture vault epoch. */
const EPOCH = "a".repeat(32);
/** Operation key of the fixtures, a canonical UUIDv7. */
const KEY = "0193b2c4-1a2b-7abc-8def-0123456789aa";
/** Recalled memory ID of the fixtures. */
const RECALLED = "0193b2c4-1a2b-7abc-8def-0123456789ab";

/** Valid create request in the shape that the memory-core adapter sends. */
function create(): Record<string, unknown> {
	return {
		session: "session-0001",
		epoch: EPOCH,
		key: KEY,
		turn: "turn-0001",
		intent: "create",
		candidate: {
			schema_version: 1,
			kind: "convention",
			condition: "When a protocol shape changes",
			learning: "Define it once in packages/protocol with Zod.",
			evidence: [
				{
					type: "test",
					command: "bun run check",
					outcome: "pass",
					observation: "The check passed.",
				},
				{ type: "user_statement", observation: "The owner said so." },
			],
			source: "packages/protocol/src/schemas/memory.ts",
		},
		attestation: [
			{ type: "test", observed_turn: "turn-0000" },
			{ type: "user_statement", observed_turn: "turn-0001" },
		],
		recalled_ids: [RECALLED],
	};
}

/** Whether the capture request schema accepts `value`. */
function accepts(value: unknown): boolean {
	return MemoryCaptureRequestSchema.safeParse(value).success;
}

describe("MemoryCaptureRequestSchema", () => {
	it("accepts a v1 create and a replace of a recalled head", () => {
		expect(accepts(create())).toBe(true);
		const prior = { memory_id: RECALLED, etag: `"${EPOCH}.3"` };
		expect(accepts({ ...create(), intent: "replace", prior })).toBe(true);
	});

	it("needs a prior for replace and refuses one for create", () => {
		const prior = { memory_id: RECALLED, etag: `"${EPOCH}.3"` };
		expect(accepts({ ...create(), prior })).toBe(false);
		expect(accepts({ ...create(), intent: "replace" })).toBe(false);
	});

	it("refuses a prior that is not a recalled ID", () => {
		const prior = {
			memory_id: "0193b2c4-1a2b-7abc-8def-0123456789ac",
			etag: `"${EPOCH}.3"`,
		};
		expect(accepts({ ...create(), intent: "replace", prior })).toBe(false);
	});

	it("refuses unknown fields, a path and the placeholder shape", () => {
		expect(accepts({ ...create(), path: "a.md" })).toBe(false);
		const request = create();
		const candidate = request.candidate as Record<string, unknown>;
		expect(
			accepts({ ...request, candidate: { ...candidate, extra: "x" } }),
		).toBe(false);
		expect(
			accepts({
				...request,
				candidate: { ...candidate, recalled_ids: [] },
			}),
		).toBe(false);
		const { learning, ...rest } = candidate;
		expect(
			accepts({ ...request, candidate: { ...rest, fact: learning } }),
		).toBe(false);
	});

	it("needs one attestation of the same type for each evidence item", () => {
		const request = create();
		const attestation = request.attestation as unknown[];
		expect(accepts({ ...request, attestation: attestation.slice(0, 1) })).toBe(
			false,
		);
		expect(
			accepts({ ...request, attestation: [...attestation].reverse() }),
		).toBe(false);
		expect(
			accepts({
				...request,
				attestation: [
					attestation[0],
					{ type: "user_statement", observed_turn: "bad turn" },
				],
			}),
		).toBe(false);
	});

	it("refuses a turn ID outside 1 to 128 URL-safe characters", () => {
		expect(accepts({ ...create(), turn: "" })).toBe(false);
		expect(accepts({ ...create(), turn: "x".repeat(129) })).toBe(false);
		expect(accepts({ ...create(), turn: "a/b" })).toBe(false);
	});

	it("refuses duplicate or too many recalled IDs", () => {
		expect(accepts({ ...create(), recalled_ids: [RECALLED, RECALLED] })).toBe(
			false,
		);
		const ten = Array.from(
			{ length: 10 },
			(_, index) =>
				`0193b2c4-1a2b-7abc-8def-${String(index).padStart(12, "0")}`,
		);
		expect(accepts({ ...create(), recalled_ids: ten })).toBe(false);
	});

	it("refuses a candidate that breaks a v1 field rule", () => {
		const request = create();
		const candidate = request.candidate as Record<string, unknown>;
		expect(
			accepts({
				...request,
				candidate: { ...candidate, source: "/etc/passwd" },
			}),
		).toBe(false);
		expect(
			accepts({
				...request,
				candidate: {
					...candidate,
					condition: "x".repeat(600),
					learning: "y".repeat(600),
				},
			}),
		).toBe(false);
	});
});
