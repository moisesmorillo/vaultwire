import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { enroll } from "@memory-core/enroll";
import { flushStaged } from "@memory-core/flush";
import { proposeCandidate } from "@memory-core/propose";
import { automaticRecall } from "@memory-core/recall";
import type { MemoryRuntime } from "@memory-core/runtime";
import { listStaged } from "@memory-core/staging";
import {
	EPOCH,
	enrolledService,
	type FakeReply,
	freezeMonotonic,
	handshakeReply,
	MEMORY_A,
	MEMORY_B,
	recallReply,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Text that only a field or value of a later Worker holds. It must reach nothing. */
const LATER = "later-worker-marker";

/** `reply` with one unknown top-level field. */
function extended(reply: FakeReply): FakeReply {
	if ("hang" in reply) return reply;
	return {
		...reply,
		body: { ...(reply.body as object), later_field: { text: LATER } },
	};
}

/** Text of every file of the memory home of `runtime`. */
async function storedText(runtime: MemoryRuntime): Promise<string> {
	const texts: string[] = [];
	for (const folder of Object.values(runtime.directories))
		for (const entry of await readdir(folder, {
			recursive: true,
			withFileTypes: true,
		}))
			if (entry.isFile())
				texts.push(await readFile(join(entry.parentPath, entry.name), "utf8"));
	return texts.join("\n");
}

/** Session context of the fixture host session in `cwd`. */
function session(cwd: string) {
	return { sessionKey: "claude-1", hostSessionId: "session-0001", cwd };
}

/** Run one automatic recall of the fixture against `routes`. */
async function recallWith(
	routes: Parameters<typeof enrolledService>[0],
	prompt = "Where should normalizeGitRemote live?",
) {
	const fixture = await enrolledService(routes);
	const context = session(fixture.repository.path);
	const outcome = await automaticRecall(fixture.runtime, {
		...context,
		turnId: "turn-1",
		prompt,
		startedAt: freezeMonotonic(fixture.runtime),
	});
	return { ...fixture, context, outcome };
}

/** Stage one candidate that names `learning`. */
async function stage(
	runtime: MemoryRuntime,
	context: ReturnType<typeof session>,
	learning: string,
) {
	const staged = await proposeCandidate(runtime, context, {
		schema_version: 1,
		kind: "procedure",
		condition: "When the flush runs",
		learning,
		evidence: [{ type: "user_statement", observation: "The owner said so." }],
		source: "packages/memory-core/src/flush.ts",
		recalled_ids: [],
	});
	if (staged.status !== "staged") throw new Error(staged.reason);
}

describe("answers of a later Worker", () => {
	it("gives the recall and keeps unknown fields away from the model and the store", async () => {
		const snippet = {
			memory_id: MEMORY_A,
			condition: "When a protocol shape changes",
			conclusion: "Define it once with Zod.",
		};
		const { runtime, outcome } = await recallWith({
			"POST /memory/v1/handshake": () => extended(handshakeReply()),
			"POST /memory/v1/recall": () =>
				extended(
					recallReply([
						{ ...snippet, later_field: LATER } as typeof snippet,
						{
							...snippet,
							memory_id: MEMORY_B,
							conclusion: LATER,
						},
					]),
				),
		});
		// The second snippet has a known shape, so it stays. It proves that the marker can be seen.
		expect(outcome.context?.split(LATER)).toHaveLength(2);
		expect(outcome.context).toContain("Define it once with Zod.");
		expect((await storedText(runtime)).split(LATER)).toHaveLength(2);
	});

	it("loses only the record with an unknown scope", async () => {
		const { runtime, outcome } = await recallWith({
			"POST /memory/v1/recall": () => {
				const reply = recallReply([
					{ memory_id: MEMORY_A, condition: "When A", conclusion: "Do A." },
					{ memory_id: MEMORY_B, condition: LATER, conclusion: "Do B." },
				]);
				if ("hang" in reply) return reply;
				const body = reply.body as { snippets: Array<{ scope: string }> };
				const last = body.snippets[1];
				if (last) last.scope = "team";
				return reply;
			},
		});
		expect(outcome.context).toContain("Do A.");
		expect(outcome.context).not.toContain("Do B.");
		expect(await storedText(runtime)).not.toContain(LATER);
	});

	it("removes a captured entry and keeps only the entry with an unknown result", async () => {
		const { runtime, context } = await recallWith({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": (request) =>
				JSON.stringify(request.body).includes("Second fact")
					? extended({
							status: 200,
							body: {
								result: "created",
								memory_id: MEMORY_A,
								etag: `"${EPOCH}.1"`,
							},
						})
					: { status: 200, body: { result: LATER } },
		});
		await stage(runtime, context, "First fact about acknowledged results.");
		await stage(runtime, context, "Second fact about the retry process.");
		const report = await flushStaged(runtime, context);
		expect(report.message).toBe("Vaultwire memory: 1 created, 1 uncertain.");
		expect(await listStaged(runtime, context.sessionKey)).toHaveLength(1);
		expect(await storedText(runtime)).not.toContain(LATER);
	});

	it("acts on a known error code with an unknown field", async () => {
		const { runtime, context } = await recallWith({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": () =>
				extended({
					status: 412,
					body: { error: "conflict", message: "x", conflict_id: MEMORY_B },
				}),
		});
		await stage(runtime, context, "One fact about acknowledged results.");
		expect((await flushStaged(runtime, context)).acknowledged.conflict).toBe(1);
	});

	it("stays silent for an unknown error code, and never shows it", async () => {
		const { runtime, outcome, repository, service } = await recallWith({
			"POST /memory/v1/recall": () => ({
				status: 429,
				body: { error: LATER, message: LATER },
			}),
		});
		expect(outcome).toEqual({});
		const refused = await enroll(
			{
				...runtime,
				fetch: (async (input: string | URL | Request, init?: RequestInit) =>
					String(input).endsWith("/memory/v1/handshake")
						? Response.json({ error: LATER, message: LATER }, { status: 403 })
						: globalThis.fetch(input, init)) as typeof fetch,
			},
			{ cwd: repository.path, origin: service.origin },
		);
		expect(refused).toEqual({ status: "refused", reason: "handshake_failed" });
	});
});
