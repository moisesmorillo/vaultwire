import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import type { AdmissionRoute, AuthorizationContext } from "@vaultwire/protocol";
import { pathKey } from "@vaultwire/protocol";
import type { BlobStore } from "@worker/application/blobs";
import type { HistoryVaultGateway } from "@worker/application/history";
import { prepareTextPayload } from "@worker/application/text-payload";
import { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import type { SqliteCapacityLimits } from "@worker/infrastructure/sqlite/capacity";
import { MemoryProjection } from "@worker/infrastructure/sqlite/memory-projection";
import { SqliteMutationCoordinator } from "@worker/infrastructure/sqlite/mutations";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { SqliteTextStore } from "@worker/infrastructure/sqlite/text-files";
import { clearTestVault } from "@worker/test-fixtures/admission";
import type { Logger } from "drizzle-orm";

/** Fixed epoch used by isolated native text-store fixtures. */
export const TEXT_FIXTURE_EPOCH = "0123456789abcdef0123456789abcdef";

/** Authorization with read, write, and delete rights for direct native tests. */
export const TEXT_FIXTURE_CONTEXT: AuthorizationContext = {
	client_id: "text-store-client",
	grant_id: "text-store-grant",
	scopes: ["vault:read", "vault:write", "vault:delete"],
};

/** Native authorities and a controllable Unix-millisecond clock for text tests. */
export type TextStoreFixture = {
	storage: DurableObjectStorage;
	admissions: SqliteAdmissionAuthority;
	coordinator: SqliteMutationCoordinator;
	store: SqliteTextStore;
	/** Memory projection that the coordinator runs after each publication. */
	projection: MemoryProjection;
	setNow: (value: number) => void;
};

/**
 * Route-free history gateway over one native text fixture. Every admission call carries `route`,
 * as the Worker binds it for one matched route.
 */
export function fixtureHistoryGateway(
	fixture: TextStoreFixture,
	route: AdmissionRoute = "rest",
): HistoryVaultGateway {
	return {
		beginMutation: (context, descriptor, key) =>
			fixture.store.beginMutation(context, descriptor, route, key),
		beginRenameSource: (context, reservation, key) =>
			fixture.store.beginRenameSource(context, reservation, route, key),
		authorize: (context, intent, admissionId) =>
			fixture.admissions.authorize(context, intent, route, admissionId),
		authorizeRenameSource: (context, intent, admissionId, key) =>
			fixture.admissions.authorizeRenameSource(
				context,
				intent,
				admissionId,
				route,
				key,
			),
		commitFileCommand: (context, intent, ticketId, command, key) =>
			fixture.store.commitFileCommand(
				context,
				intent,
				ticketId,
				command,
				route,
				key,
			),
		finishAdmission: (context, ticketId, completion) =>
			fixture.admissions.finish(context, ticketId, completion),
		readHistory: (context, request) =>
			fixture.store.readHistory(context, request),
	};
}

/** Vector environment of the fixture memory projection. */
export const TEXT_FIXTURE_MEMORY_ENVIRONMENT = "https://service.test";

/**
 * Memory projection for native tests: the given clock, and issue IDs `issue-0001`,
 * `issue-0002`, and so on, so creation order is also ID order. `enabled` is the `MEMORY_ENABLED`
 * state, on by default. A function makes it switchable during one test. `environment` is the
 * vector environment, the fixture origin by default. `null` models an unset `SERVICE_ORIGIN`.
 */
export function testMemoryProjection(
	now: () => number,
	enabled: boolean | (() => boolean) = true,
	environment: string | null = TEXT_FIXTURE_MEMORY_ENVIRONMENT,
): MemoryProjection {
	let issue = 0;
	const isEnabled = typeof enabled === "function" ? enabled : () => enabled;
	return new MemoryProjection({
		/** Read the flag at each call, so a test can turn the projection off and on. */
		get enabled() {
			return isEnabled();
		},
		environment: environment ?? undefined,
		now,
		newIssueId: () => `issue-${String(++issue).padStart(4, "0")}`,
	});
}

/**
 * Memory options of {@link withTextStore}. `enabled` sets `MEMORY_ENABLED` for the default
 * projection. `projection` replaces the default projection, built with the fixture clock.
 * `wrapStorage` returns the storage that the coordinator and its capacity policy see, for example
 * one with a fake `databaseSize`.
 */
export type TextStoreMemoryOptions = Readonly<{
	enabled?: boolean;
	projection?: (now: () => number) => MemoryProjection;
	wrapStorage?: (storage: DurableObjectStorage) => DurableObjectStorage;
}>;

/** Capture all rows that conditional publication can change or consume in one test vault. */
export function captureTextStoreState(storage: DurableObjectStorage) {
	return {
		files: storage.sql.exec("SELECT * FROM files ORDER BY path").toArray(),
		revisions: storage.sql
			.exec("SELECT * FROM revisions ORDER BY path, rev")
			.toArray(),
		changes: storage.sql.exec("SELECT * FROM changes ORDER BY seq").toArray(),
		fts: storage.sql
			.exec("SELECT rowid, path, content FROM files_fts ORDER BY rowid")
			.toArray(),
		meta: storage.sql
			.exec("SELECT key, value FROM meta ORDER BY key")
			.toArray(),
		receipts: storage.sql
			.exec("SELECT * FROM receipts ORDER BY client_id, key")
			.toArray(),
		blobRefs: storage.sql
			.exec("SELECT * FROM blob_refs ORDER BY hash")
			.toArray(),
		admissions: storage.sql
			.exec("SELECT * FROM operation_admissions ORDER BY id")
			.toArray(),
		claims: storage.sql
			.exec("SELECT * FROM mutation_claims ORDER BY client_id, key")
			.toArray(),
	};
}

/** Seed one live Markdown path plus exact history, feed, FTS, receipt, and unrelated admission ownership. */
export async function seedLiveTextState(
	storage: DurableObjectStorage,
	input: {
		path: string;
		content: string;
		revision?: number;
		sequence?: number;
	},
): Promise<void> {
	const payload = await prepareTextPayload(
		new TextEncoder().encode(input.content),
	);
	const revision = input.revision ?? 1;
	const sequence = input.sequence ?? 1;
	storage.sql.exec(
		"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,deleted,updated_at,origin) VALUES (?, ?, ?, ?, ?, ?, 'text', ?, 0, 321, 'seed-client')",
		input.path,
		pathKey(input.path),
		revision,
		sequence,
		payload.payload_hash,
		payload.size,
		payload.content,
	);
	storage.sql.exec(
		"INSERT INTO revisions(path,rev,hash,size,kind,content,deleted,origin,at) VALUES (?, ?, ?, ?, 'text', ?, 0, 'seed-client', 321)",
		input.path,
		revision,
		payload.payload_hash,
		payload.size,
		payload.content,
	);
	storage.sql.exec(
		"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (?, 'put', ?, ?, ?, 'seed-client', 321)",
		sequence,
		input.path,
		revision,
		payload.payload_hash,
	);
	if (input.path.endsWith(".md"))
		storage.sql.exec(
			"INSERT INTO files_fts(path,content) VALUES (?, ?)",
			input.path,
			payload.content,
		);
	storage.sql.exec(
		"UPDATE meta SET value = ? WHERE key = 'head_seq'",
		String(sequence),
	);
	storage.sql.exec("UPDATE meta SET value = '1' WHERE key = 'live_file_count'");
	storage.sql.exec(
		"INSERT INTO receipts(client_id,key,fingerprint,status,body,at) VALUES ('seed-client','seed-receipt','seed-fingerprint',201,'{}',321)",
	);
	storage.sql.exec(
		"INSERT INTO operation_admissions(id,client_id,grant_id,epoch,fingerprint,admitted_at,expires_at,state) VALUES ('ffffffffffffffffffffffffffffffff','unrelated-client','unrelated-grant',?,'unrelated-fingerprint',10,50000,'uncertain')",
		TEXT_FIXTURE_EPOCH,
	);
	storage.sql.exec(
		"INSERT INTO mutation_claims(client_id,key,admission_id) VALUES ('unrelated-client','unrelated-key-01','ffffffffffffffffffffffffffffffff')",
	);
}

/** Access a real native Vault stub with an explicit eviction seam. */
export type EvictableTextVault = Readonly<{
	stub: ReturnType<typeof env.VAULTS.get>;
	evict: () => Promise<void>;
}>;

/** Seed one real Vault actor so its committed rows survive a controlled eviction. */
export async function createEvictableTextVault(
	path: string,
	content: string,
): Promise<EvictableTextVault> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	await runInDurableObject(stub, async (_instance, state) => {
		clearTestVault(state.storage);
		state.storage.sql.exec("PRAGMA foreign_keys = ON");
		initializeVaultStorage(
			state.storage,
			() => TEXT_FIXTURE_EPOCH,
			() => Date.now(),
		);
		await seedLiveTextState(state.storage, { path, content });
	});
	return Object.freeze({ stub, evict: () => evictDurableObject(stub) });
}

/**
 * Create a real SQLite vault and all Task 3 collaborators inside a disposable Durable Object.
 * `memory` is `false` to unset `MEMORY_ENABLED`, or a {@link TextStoreMemoryOptions} value.
 */
export async function withTextStore(
	assert: (fixture: TextStoreFixture) => Promise<void>,
	logger?: Logger,
	blobStore?: BlobStore,
	capacityLimits?: SqliteCapacityLimits,
	memory: boolean | TextStoreMemoryOptions = true,
): Promise<void> {
	const options: TextStoreMemoryOptions =
		typeof memory === "boolean" ? { enabled: memory } : memory;
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	await runInDurableObject(stub, async (_instance, state) => {
		const storage = state.storage;
		clearTestVault(storage);
		storage.sql.exec("PRAGMA foreign_keys = ON");
		initializeVaultStorage(
			storage,
			() => TEXT_FIXTURE_EPOCH,
			() => 10_000,
		);
		let now = 10_000;
		let sequence = 0;
		const admissions = new SqliteAdmissionAuthority(storage, {
			now: () => now,
			newTicketId: () => (++sequence).toString(16).padStart(32, "0"),
			logger,
		});
		const projection =
			options.projection?.(() => now) ??
			testMemoryProjection(() => now, options.enabled ?? true);
		const coordinator = new SqliteMutationCoordinator(
			options.wrapStorage?.(storage) ?? storage,
			admissions,
			{
				now: () => now,
				logger,
				memory: projection,
			},
			capacityLimits,
		);
		const store = new SqliteTextStore(storage, coordinator, {
			now: () => now,
			logger,
			blobStore,
		});
		await assert({
			storage,
			admissions,
			coordinator,
			store,
			projection,
			setNow: (value) => {
				now = value;
			},
		});
	});
}
