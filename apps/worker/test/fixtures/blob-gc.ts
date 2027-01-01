/**
 * Fixtures for the tests of the cleanup of unused attachment files.
 * @packageDocumentation
 */
import type {
	BlobGcGuardState,
	BlobGcGuardStore,
} from "@worker/application/blob-gc-guard";

/**
 * Add `count` current text files to the file registry of `storage`. A cleanup refuses each run
 * while the vault has no current file and the storage has files, so a test of a run that must
 * go on needs a registry that is not empty. Each call must use its own `prefix`.
 */
export function seedCurrentFiles(
	storage: DurableObjectStorage,
	count: number,
	prefix = "seed",
): void {
	for (let index = 0; index < count; index += 1) {
		const path = `${prefix}/${index}.md`;
		storage.sql.exec(
			"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,deleted,updated_at,origin) VALUES (?,?,1,?,?,1,'text','x',0,1,'seed')",
			path,
			path,
			1_000_000 + index,
			"0".repeat(64),
		);
	}
}

/** A guard store in memory, with the condition on the version that the bucket gives. */
export interface MemoryGuardStore extends BlobGcGuardStore {
	/** The stored guard text, or `null` while no guard exists. */
	text: string | null;
	/** Count of writes that the store accepted. */
	writes: number;
	/** Count of reads. */
	reads: number;
	/** Make the next reads and writes reject, or stop that. */
	fail(on: boolean): void;
}

/**
 * Make a guard store in memory. A write applies only when `version` names the stored guard, or
 * is `null` while none exists, as the conditional put of the bucket does. `initial` is the first
 * guard state, or a text that does not decode.
 */
export function memoryGuardStore(
	initial?: BlobGcGuardState | string,
): MemoryGuardStore {
	let version = 0;
	let failing = false;
	const store: MemoryGuardStore = {
		text:
			initial === undefined
				? null
				: typeof initial === "string"
					? initial
					: JSON.stringify(initial),
		writes: 0,
		reads: 0,
		/** Make each later read and write reject, or stop that. */
		fail(on) {
			failing = on;
		},
		/** Give the stored guard with its version, as the bucket store does. */
		async readGuard() {
			if (failing) throw new Error("synthetic guard read failure");
			store.reads += 1;
			if (store.text === null) return { kind: "absent" };
			try {
				return {
					kind: "state",
					version: String(version),
					state: JSON.parse(store.text) as BlobGcGuardState,
				};
			} catch {
				return { kind: "invalid", version: String(version) };
			}
		},
		/** Store `state` only when `expected` names the stored guard. */
		async writeGuard(state, expected) {
			if (failing) throw new Error("synthetic guard write failure");
			const current = store.text === null ? null : String(version);
			if (expected !== current) return null;
			version += 1;
			store.writes += 1;
			store.text = JSON.stringify(state);
			return String(version);
		},
	};
	return store;
}

/** Give the guard state that a memory store holds now. */
export function storedGuard(store: MemoryGuardStore): BlobGcGuardState {
	if (store.text === null) throw new Error("The store holds no guard");
	return JSON.parse(store.text) as BlobGcGuardState;
}
