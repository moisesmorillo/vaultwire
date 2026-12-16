/**
 * Make the stored access token of each binding in one isolated memory home look expired, as after
 * a long sleep of the machine. A driver runs it between two steps, with the memory home as its
 * only argument. The refresh token stays valid. It changes only the file secret store that the
 * harness selected, and it prints nothing.
 * @packageDocumentation
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Folder of the file secret store. */
const folder = join(process.argv[2] ?? "", "state", "secrets");
for (const name of readdirSync(folder)) {
	const path = join(folder, name);
	const text = readFileSync(path, "utf8");
	const expired = text.replace(/"expires_at":\s*\d+/, '"expires_at":1');
	if (expired !== text) writeFileSync(path, expired);
}
