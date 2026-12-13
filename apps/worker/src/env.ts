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
}

/** Explicit environment contract consumed by the Vault adapter, not a runtime validation schema. */
export interface Env extends WorkerBindings {}

declare global {
	namespace Cloudflare {
		/** Gives native test bindings the same capabilities as the production Worker environment. */
		interface Env extends WorkerBindings {}
	}
}
