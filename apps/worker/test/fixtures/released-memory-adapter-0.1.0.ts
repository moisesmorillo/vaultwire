/**
 * Frozen wire contract of the memory package 0.1.0, the first released version: the requests
 * that it sends and the schemas with which it reads the answers. Installed copies of that
 * version keep this behavior, so never change this file to make a test pass. It repeats each rule
 * and imports nothing from `@vaultwire/protocol`, because the current schemas can change.
 * @packageDocumentation
 */
import { z } from "zod";

/** Vault epoch: 32 lowercase hex digits with a letter. */
const Epoch = z.string().regex(/^(?=.*[a-f])[0-9a-f]{32}$/);
/** Quoted epoch and revision. */
const ETag = z.string().regex(/^"(?=.*[a-f])[0-9a-f]{32}\.[1-9][0-9]*"$/);
/** Canonical UUIDv7. */
const Id = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
	);
/** UTF-8 byte length. */
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
/** Display label of a scope. */
const Label = z
	.string()
	.min(1)
	.refine((value) => bytes(value) <= 512);

/** Reader of the handshake answer. It drops an unknown field, as each reader of this file. */
export const ReleasedHandshake = z.object({
	epoch: Epoch,
	project_id: z.string().regex(/^[0-9a-f]{32}$/),
	scope_label: Label,
});

/** One snippet with a scope that 0.1.0 knows. */
const Snippet = z
	.object({
		memory_id: Id,
		scope: z.enum(["project", "general"]),
		scope_label: Label,
		etag: ETag,
		condition: z.string().min(1),
		conclusion: z.string().min(1),
	})
	.refine(
		(snippet) => bytes(snippet.condition) + bytes(snippet.conclusion) <= 1_024,
	);

/** Reader of the recall answer. A snippet with an unknown scope goes away alone. */
export const ReleasedRecall = z.object({
	epoch: Epoch,
	snippets: z
		.array(
			z.union([
				Snippet,
				z
					.object({ ...Snippet.shape, scope: z.string() })
					.refine(
						(snippet) =>
							Snippet.safeParse({ ...snippet, scope: "project" }).success,
					)
					.transform(() => null),
			]),
		)
		.max(3)
		.transform((snippets) => snippets.filter((snippet) => snippet !== null)),
	coverage: z.string(),
	semantic_coverage: z.string(),
});

/** Reader of the capture answer. */
export const ReleasedCapture = z.discriminatedUnion("result", [
	z.object({ result: z.literal("created"), memory_id: Id, etag: ETag }),
	z.object({ result: z.literal("duplicate"), memory_id: Id, etag: ETag }),
	z.object({
		result: z.literal("replaced"),
		memory_id: Id,
		etag: ETag,
		supersedes: Id,
	}),
	z.object({ result: z.literal("retired") }),
]);

/** Reader of an error answer, with the codes on which 0.1.0 acts. */
export const ReleasedError = z.union([
	z.object({
		error: z.literal("conflict"),
		message: z.string(),
		conflict_id: Id,
	}),
	z.object({
		error: z.enum([
			"revoked",
			"capped",
			"epoch_mismatch",
			"operation_expired",
			"invalid_request",
			"memory_capacity",
		]),
		message: z.string(),
		retry_after: z.number().int().positive().optional(),
	}),
]);

/** Host session ID of every request below. */
export const RELEASED_SESSION = "session-0001";

/** Handshake request. */
export function releasedHandshakeRequest(remote: string) {
	return { remote, session: RELEASED_SESSION };
}

/**
 * Recall requests of one turn: the automatic one, a deliberate one, and one after a failed
 * command. Version 0.1.0 sends the last one only after a reply that names `work-recall`.
 */
export function releasedRecallRequests(turn: number) {
	const common = { session: RELEASED_SESSION, turn };
	return {
		automatic: {
			query: "parseRemote generator",
			...common,
			budget_ms: 700,
		},
		deliberate: { query: "parseRemote", ...common },
		work: { query: "parseRemote", ...common, kind: "work" },
	};
}

/** Capture request of a new fact, or of one that replaces `prior`. */
export function releasedCaptureRequest(options: {
	epoch: string;
	key: string;
	learning: string;
	prior?: { memory_id: string; etag: string };
}) {
	const { epoch, key, learning, prior } = options;
	return {
		session: RELEASED_SESSION,
		epoch,
		key,
		turn: "turn-0001",
		recalled_ids: prior ? [prior.memory_id] : [],
		candidate: {
			schema_version: 1,
			kind: "incident",
			condition: "When the parseRemote test fails",
			learning,
			evidence: [{ type: "user_statement", observation: "The owner said so." }],
			source: "src/remote.ts",
		},
		attestation: [{ type: "user_statement", observed_turn: "turn-0001" }],
		...(prior ? { intent: "replace", prior } : { intent: "create" }),
	};
}
