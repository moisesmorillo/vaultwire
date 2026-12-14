import {
	type FileFailure,
	FOLDER_GUIDE_LIMITS,
	type FolderGuide,
	type FolderGuideProblem,
	PathSchema,
	pathKey,
} from "@vaultwire/protocol";

/**
 * Folder-guide configuration of one deployment, parsed from `MCP_FOLDER_GUIDE_NAME`.
 * `off`: the variable is unset or empty, so reads carry no guide fields and no gate runs.
 * `on`: `name` is the NFC guide file name and `nameKey` its protocol path key.
 * `invalid`: the variable is set but not a valid guide name. It fails closed: reads omit guide
 * fields, legacy admissions cannot activate, and MCP mutations refuse with `guide_config_invalid`.
 */
export type FolderGuideConfig =
	| { kind: "off" }
	| { kind: "on"; name: string; nameKey: string }
	| { kind: "invalid" };

/** A configuration with a valid guide name, the only one that looks up chains. */
export type ActiveFolderGuideConfig = Extract<
	FolderGuideConfig,
	{ kind: "on" }
>;

/**
 * The spec §7.6 conflict copy name: `<stem> (conflict <device-name> <YYYY-MM-DD HHmm> r<R>).<ext>`.
 * The stem and the device name can be empty. The match ignores case, because guides match by
 * path key.
 */
const CONFLICT_COPY_NAME =
	/ \(conflict .* [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{4} r[0-9]+\)\.[^./]+$/iu;

/**
 * Parse the guide file name once. Unset or empty is `off`. A valid name is one protocol path
 * segment after NFC normalization, with no separator, that ends in `.md` (any case, as the
 * Markdown classifier reads it) and does not match the conflict copy name format. Any other
 * value is `invalid`. The result never echoes an invalid value.
 */
export function parseFolderGuideConfig(
	value: string | undefined,
): FolderGuideConfig {
	if (value === undefined || value === "") return { kind: "off" };
	const parsed = PathSchema.safeParse(value);
	if (!parsed.success) return { kind: "invalid" };
	const name = parsed.data;
	if (
		name.includes("/") ||
		!name.toLowerCase().endsWith(".md") ||
		CONFLICT_COPY_NAME.test(name)
	)
		return { kind: "invalid" };
	return { kind: "on", name, nameKey: pathKey(name) };
}

/**
 * Whether `path` is a guide path: its last segment has the configured name key. Liveness does
 * not matter. `false` when the feature is off or invalid, or when `path` is not a valid
 * protocol path.
 */
export function isGuidePath(path: string, config: FolderGuideConfig): boolean {
	if (config.kind !== "on") return false;
	const parsed = PathSchema.safeParse(path);
	if (!parsed.success) return false;
	const last = parsed.data.slice(parsed.data.lastIndexOf("/") + 1);
	return pathKey(last) === config.nameKey;
}

/**
 * Whether an MCP read selection may receive a guide token: the read must ask for the whole note,
 * with no offset, no length, and no `exclude_frontmatter`. A body-only read skips the guide
 * frontmatter, so it never proves a full read. This is the single place that decides it.
 */
export function requestsGuideToken(selection: {
	offset?: number;
	length?: number;
	exclude_frontmatter?: boolean;
}): boolean {
	return (
		selection.offset === undefined &&
		selection.length === undefined &&
		selection.exclude_frontmatter !== true
	);
}

/**
 * Whether a selected live inline row is usable as a guide by its stored UTF-8 size. Blob rows
 * and tombstones are never usable. Callers check those first.
 */
export function isUsableGuideSize(size: number): boolean {
	return size <= FOLDER_GUIDE_LIMITS.maxGuideBytes;
}

/**
 * One live guide of a chain, with the revision that the lookup selected. An unusable guide
 * also appears in {@link GuideChain.problems} with its reason.
 */
export type GuideChainEntry = {
	path: string;
	rev: number;
};

/**
 * Guide chain of one path, as one transaction selected it. `guides` holds at most
 * `FOLDER_GUIDE_LIMITS.maxChain` live guides, nearest the root first. `problems` lists the
 * unusable guides in order, then `chain_too_long` with the first guide that did not fit.
 */
export type GuideChain = {
	guides: GuideChainEntry[];
	problems: FolderGuideProblem[];
};

/** Project a chain to the public `guide` read field, or `undefined` when it is empty. */
export function describeGuideChain(chain: GuideChain): FolderGuide | undefined {
	if (chain.guides.length === 0 && chain.problems.length === 0)
		return undefined;
	return {
		chain: chain.guides.map((guide) => guide.path),
		...(chain.problems.length === 0 ? {} : { problems: chain.problems }),
	};
}

/**
 * Immutable delivery record of one full guide read: the vault epoch, the canonical guide path,
 * and the revision that the read selected with the content. A guide token signs exactly this.
 */
export type GuideDeliveryRecord = {
	epoch: string;
	path: string;
	rev: number;
};

/**
 * Guide work that the Vault asks of one content read on the MCP route with the feature on.
 * `token` asks for a delivery record. `etag` is the caller ETag. A mismatch records none.
 */
export type GuideReadSelection = {
	config: ActiveFolderGuideConfig;
	token: boolean;
	etag?: string;
};

/** A delivery record and the stored key text that must sign it after the read commits. */
export type GuideDelivery = {
	record: GuideDeliveryRecord;
	key: string;
};

/**
 * Set-membership key of one delivery record: its epoch, path, and revision. Two records match
 * only when all three are equal, so a token for another epoch, path, or revision never matches.
 */
export function guideRecordKey(record: GuideDeliveryRecord): string {
	return JSON.stringify([record.epoch, record.path, record.rev]);
}

/**
 * Where the verified records of a write gate come from. `tokens`: the MCP `guide_tokens` of the
 * call, verified for the caller grant. The gate runs only on the `mcp` route. `upload_grant`: the
 * records that a signed upload grant stored at issue. Only the Vault builds this source, from the
 * stored grant row of the URL token, and the gate runs only on the `rest` capability route.
 */
export type GuideGateSource = "tokens" | "upload_grant";

/**
 * Write gate of one mutation, prepared by the Vault before its transactions. There is no gate
 * while the feature is off, and none for a REST write other than a signed upload. `invalid`: the
 * configuration or the stored token key is not valid, so the gate refuses with
 * `guide_config_invalid`. `on`: the configuration and the verified records (see
 * {@link guideRecordKey}). `source` selects the route on which the gate runs.
 */
export type GuideWriteGate =
	| { kind: "invalid"; source: GuideGateSource }
	| {
			kind: "on";
			source: GuideGateSource;
			config: ActiveFolderGuideConfig;
			verified: ReadonlySet<string>;
	  };

/** A refusal of the write gate. Every kind but `guide_config_invalid` is definitive. */
export type GuideGateFailure = Extract<
	FileFailure,
	{
		kind:
			| "guide_config_invalid"
			| "guide_protected"
			| "guide_unusable"
			| "guide_required";
	}
>;

/**
 * Compare the live chain of a target path with the verified token records, after the caller
 * has checked the configuration and the protected path. The first chain problem gives
 * `guide_unusable` with its path and reason, because only the owner can repair it and a token
 * cannot replace it. Otherwise every chain guide without a record of the same epoch, path, and
 * revision is listed in `guide_required`, nearest the root first (at most 8, the chain bound).
 * Extra records are ignored. Returns `undefined` when the gate passes.
 *
 * @param epoch - Current vault epoch, read in the same transaction as `chain`.
 */
export function compareGuideChain(
	chain: GuideChain,
	verified: ReadonlySet<string>,
	epoch: string,
): GuideGateFailure | undefined {
	const [problem] = chain.problems;
	if (problem !== undefined)
		return {
			kind: "guide_unusable",
			path: problem.path,
			reason: problem.reason,
		};
	const missing = chain.guides
		.filter(
			(guide) =>
				!verified.has(
					guideRecordKey({ epoch, path: guide.path, rev: guide.rev }),
				),
		)
		.map((guide) => guide.path);
	return missing.length === 0 ? undefined : { kind: "guide_required", missing };
}

/**
 * Whether a gate refusal is definitive. A definitive refusal deletes its exact idempotency
 * claim, so an immediate retry with the same key can claim it again. `guide_config_invalid`
 * is not definitive: the owner must fix the deployment, and the claim keeps its deadline.
 */
export function isDefinitiveGuideRefusal(failure: GuideGateFailure): boolean {
	return failure.kind !== "guide_config_invalid";
}
