/**
 * Program commands that the Codex hooks name to the user, built with the core `enrollCommand`
 * and `flushCommand` from the path of the plugin program bundle.
 * @packageDocumentation
 */
import { enrollCommand, flushCommand } from "@vaultwire/memory-core";

/** Command texts when the bundle path needs a shell escape, with a placeholder folder. */
const FALLBACK = {
	enroll: 'node "<plugin folder>/dist/cli.js" enroll',
	flush: 'node "<plugin folder>/dist/cli.js" flush',
};

/**
 * Enroll and flush commands of the program bundle at `programPath`. The core refuses a path
 * that needs a shell escape, such as one with a `"`. Then both commands use a fixed text with a
 * placeholder, so a hook never fails for an unusual plugin folder.
 */
export function programCommands(programPath: string): {
	enroll: string;
	flush: string;
} {
	try {
		return {
			enroll: enrollCommand(programPath),
			flush: flushCommand(programPath),
		};
	} catch {
		return FALLBACK;
	}
}
