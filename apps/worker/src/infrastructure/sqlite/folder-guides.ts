import { FOLDER_GUIDE_LIMITS, PathSchema, pathKey } from "@vaultwire/protocol";
import {
	type ActiveFolderGuideConfig,
	compareGuideChain,
	type GuideChain,
	type GuideDeliveryRecord,
	type GuideGateFailure,
	type GuideWriteGate,
	isGuidePath,
	isUsableGuideSize,
} from "@worker/application/folder-guides";
import {
	decodeGuideTokenKey,
	encodeGuideTokenKey,
} from "@worker/application/guide-tokens";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { files, meta } from "@worker/infrastructure/sqlite/schema-model";
import { and, eq, sql } from "drizzle-orm";

/**
 * `meta` key of the guide token key: 43 characters of unpadded base64url text for 32 random
 * bytes. It is not part of the schema version, and the startup validator ignores it.
 */
export const GUIDE_TOKEN_KEY_META = "guide_token_key_v1";

/**
 * Look up the guide chain of `path` inside the caller transaction. For each folder level from the
 * root to the folder of `path` (at most 32), it runs one point read on the `files_live_key`
 * partial index: the live row whose path key is the key of `<folder>/<guide name>`. It selects
 * only path, revision, kind, and size, so it reads no content and parses nothing. Tombstones are
 * not guides, and the lookup continues past them. A level whose candidate path breaks the
 * protocol path bounds cannot hold a guide and issues no statement.
 *
 * A blob guide is unusable with reason `blob`. An inline guide over 65,536 UTF-8 bytes is
 * unusable with reason `too_large`. The chain keeps the 8 guides nearest the root. A 9th guide
 * adds `chain_too_long` with its path and ends the lookup. The lookup caches nothing across calls.
 */
export function readGuideChain(
	tx: VaultTransaction,
	path: string,
	config: ActiveFolderGuideConfig,
): GuideChain {
	const chain: GuideChain = { guides: [], problems: [] };
	const segments = path.split("/");
	for (let level = 0; level < segments.length; level += 1) {
		const folder = segments.slice(0, level).join("/");
		const candidate = PathSchema.safeParse(
			folder === "" ? config.name : `${folder}/${config.name}`,
		);
		if (!candidate.success) continue;
		const row = tx
			.select({
				path: files.path,
				rev: files.rev,
				kind: files.kind,
				size: files.size,
			})
			.from(files)
			.where(
				and(
					eq(files.pathKey, pathKey(candidate.data)),
					sql`${files.deleted} = 0`,
				),
			)
			.all()[0];
		if (row?.path == null) continue;
		if (chain.guides.length === FOLDER_GUIDE_LIMITS.maxChain) {
			chain.problems.push({ path: row.path, reason: "chain_too_long" });
			break;
		}
		const reason =
			row.kind === "blob"
				? ("blob" as const)
				: isUsableGuideSize(row.size)
					? undefined
					: ("too_large" as const);
		chain.guides.push({ path: row.path, rev: row.rev });
		if (reason !== undefined) chain.problems.push({ path: row.path, reason });
	}
	return chain;
}

/**
 * Return the guide token key text inside the caller transaction, creating it on first use. One
 * insert keeps an existing row (`ON CONFLICT DO NOTHING`), then a read in the same transaction
 * takes the stored value. Returns `undefined` when that value does not decode to exactly 32
 * bytes, so the caller fails closed with `guide_config_invalid`. The stored value never changes.
 */
export function ensureGuideTokenKey(tx: VaultTransaction): string | undefined {
	tx.insert(meta)
		.values({
			key: GUIDE_TOKEN_KEY_META,
			value: encodeGuideTokenKey(crypto.getRandomValues(new Uint8Array(32))),
		})
		.onConflictDoNothing()
		.run();
	const stored = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, GUIDE_TOKEN_KEY_META))
		.all()[0]?.value;
	return stored !== undefined && decodeGuideTokenKey(stored) !== undefined
		? stored
		: undefined;
}

/**
 * Run the write gate for `path` inside the caller transaction. It is synchronous: the Vault
 * verified the records before the transaction. The order is fixed. An `invalid` gate refuses with
 * `guide_config_invalid`. A guide path, live or not, refuses with `guide_protected`. Otherwise the
 * live chain of `path` and the current epoch, both read here, go to {@link compareGuideChain}.
 * Returns `undefined` when the write may continue. It writes nothing.
 */
export function checkGuideGateInTransaction(
	tx: VaultTransaction,
	gate: GuideWriteGate,
	path: string,
): GuideGateFailure | undefined {
	const checked = passGuideGateInTransaction(tx, gate, path);
	return checked.ok ? undefined : checked.failure;
}

/**
 * Run the write gate for `path` as {@link checkGuideGateInTransaction} does, and on a pass return
 * the delivery record of each guide in the live chain: the current epoch, the guide path, and the
 * revision that this transaction selected, nearest the root first, at most 8. An empty chain
 * returns no records. A passing gate verified every returned record, so a signed upload grant can
 * store them as the chain that the caller proved at issue. It writes nothing.
 */
export function passGuideGateInTransaction(
	tx: VaultTransaction,
	gate: GuideWriteGate,
	path: string,
):
	| { ok: true; records: GuideDeliveryRecord[] }
	| { ok: false; failure: GuideGateFailure } {
	if (gate.kind === "invalid")
		return { ok: false, failure: { kind: "guide_config_invalid" } };
	if (isGuidePath(path, gate.config))
		return { ok: false, failure: { kind: "guide_protected" } };
	const epoch = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, "epoch"))
		.all()[0]?.value;
	if (epoch === undefined) throw new Error("Missing vault epoch metadata");
	const chain = readGuideChain(tx, path, gate.config);
	const failure = compareGuideChain(chain, gate.verified, epoch);
	if (failure !== undefined) return { ok: false, failure };
	return {
		ok: true,
		records: chain.guides.map((guide) => ({
			epoch,
			path: guide.path,
			rev: guide.rev,
		})),
	};
}
