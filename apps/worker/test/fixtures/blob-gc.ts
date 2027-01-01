/**
 * Fixtures for the tests of the cleanup of unused attachment files.
 * @packageDocumentation
 */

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
