/**
 * Last turn number of each host session. The service refuses a turn number that is lower than
 * the last one it saw in the session. The session state belongs to one host process, so a
 * session that the user resumes in another process would count from 1 again and get no memory.
 * One small file for each host session keeps the number. Its name is a hash, so it holds no
 * readable ID.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
	ensurePrivateDirectory,
	pruneOldFiles,
	readPrivateJson,
	writePrivateJson,
} from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";
import { z } from "zod";

/** Stored turn number of one host session. */
const TurnCountSchema = z
	.object({ version: z.literal(1), turn: z.number().int().nonnegative() })
	.strict();

/** Folder of the turn numbers in the state directory of `runtime`. */
function turnDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "turns");
}

/** Path of the turn number of one host session. */
function turnPath(runtime: MemoryRuntime, hostSessionId: string): string {
	const name = createHash("sha256")
		.update(hostSessionId, "utf8")
		.digest("hex")
		.slice(0, 32);
	return join(turnDirectory(runtime), `${name}.json`);
}

/** Last stored turn number of `hostSessionId`, or 0. A bad file counts as 0. */
export async function lastTurn(
	runtime: MemoryRuntime,
	hostSessionId: string,
): Promise<number> {
	return readPrivateJson(
		turnPath(runtime, hostSessionId),
		TurnCountSchema,
	).then(
		(stored) => stored?.turn ?? 0,
		() => 0,
	);
}

/**
 * Store the turn number `turn` of `hostSessionId`. The first turn of a session also removes the
 * files that no session changed for 30 days. A failed write is ignored: a later resume then
 * gets no memory until its turn number is higher than the old one.
 */
export async function storeTurn(
	runtime: MemoryRuntime,
	hostSessionId: string,
	turn: number,
): Promise<void> {
	try {
		await ensurePrivateDirectory(turnDirectory(runtime));
		await writePrivateJson(turnPath(runtime, hostSessionId), {
			version: 1,
			turn,
		});
		if (turn === 1) await pruneOldFiles(turnDirectory(runtime), runtime.now());
	} catch {
		// The turn itself goes on.
	}
}
