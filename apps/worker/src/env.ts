import type { Vault } from "@worker/infrastructure/durable-object/vault";

/** Native Worker capabilities shared by deployment typing and the Workers test environment. */
interface WorkerBindings {
	VAULTS: DurableObjectNamespace<Vault>;
	R2_BUCKET: R2Bucket;
	BACKUP_BUCKET: R2Bucket;
	OAUTH_KV?: KVNamespace;
	/** Stable Durable Object key shared across Worker scripts that transfer the Vault namespace. */
	VAULT_OBJECT_NAME?: string;
	SERVICE_ORIGIN?: string;
	ACCESS_TEAM_DOMAIN?: string;
	ACCESS_AUDIENCE?: string;
	OWNER_SUBJECT?: string;
	/**
	 * Lets the Vault start a cleanup of unused blobs each night only when it equals `"on"`. Any
	 * other value, or absence, means that only the owner starts a cleanup.
	 */
	BLOB_GC_AUTOMATIC?: string;
	/**
	 * The second setting of the automatic cleanup. Only the exact value `"yes"` states that the
	 * owner confirmed that no other vault, and no earlier `Vault` object, keeps files in the blob
	 * bucket. Without it, `BLOB_GC_AUTOMATIC` starts nothing, and the console says why.
	 */
	BLOB_GC_SHARED_BUCKET_CONFIRMED?: string;
	/**
	 * Optional MCP `serverInfo.title` for this deployment. Trimmed. Empty, whitespace-only, or
	 * longer than 100 UTF-16 code units after trimming means the default "Vaultwire".
	 */
	MCP_SERVER_TITLE?: string;
	/**
	 * Optional MCP `serverInfo.description` for this deployment. Trimmed. Empty, whitespace-only,
	 * or longer than 500 UTF-16 code units after trimming means the built-in default description.
	 */
	MCP_SERVER_DESCRIPTION?: string;
	/**
	 * Enables the agent-memory resource `<SERVICE_ORIGIN>/memory` only when it equals `"true"`.
	 * Any other value, or absence, keeps every memory route, its metadata and its scopes absent.
	 */
	MEMORY_ENABLED?: string;
	/**
	 * Workers AI binding of the semantic memory path (`@cf/baai/bge-m3`). Without it, or without
	 * `MEMORY_VECTORS`, recall is literal-only with `semantic_coverage: "disabled"`, and the
	 * indexer does nothing. The test configurations have no such binding.
	 */
	AI?: Ai;
	/**
	 * Vectorize binding of the shared memory index `vaultwire-memory-bge-m3-v1`, one namespace per
	 * scope. It holds only memory ID, revision and epoch as metadata, never note text.
	 */
	MEMORY_VECTORS?: Vectorize;
	/**
	 * Optional MCP folder-guide file name, such as `AGENTS.md`. Unset or empty turns folder guides
	 * off. A valid value is one path segment that ends in `.md` and is not a conflict copy name.
	 * Every live note with that name, by path key, is a guide for its folder and the folders below.
	 * Any other value fails closed: MCP reads omit guide fields and the Vault logs
	 * `guide_config_invalid`. The owner sets it as a deployment variable, never in a committed
	 * wrangler file. Set it only after the longest admission deadline after the deploy.
	 */
	MCP_FOLDER_GUIDE_NAME?: string;
}

/** Explicit environment contract consumed by the Vault adapter, not a runtime validation schema. */
export interface Env extends WorkerBindings {}

declare global {
	namespace Cloudflare {
		/** Gives native test bindings the same capabilities as the production Worker environment. */
		interface Env extends WorkerBindings {}
	}
}
