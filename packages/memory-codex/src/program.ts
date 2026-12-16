/**
 * Program command that the Codex hooks name to the user, built with the core `enrollCommand`
 * from the path of the plugin program bundle.
 * @packageDocumentation
 */
import { enrollCommand } from "@vaultwire/memory-core";

/** Command text when the bundle path needs a shell escape, with a placeholder folder. */
const FALLBACK = {
	enroll: 'node "<plugin folder>/dist/cli.js" enroll',
};

/**
 * Enroll command of the program bundle at `programPath`. The core refuses a path that needs a
 * shell escape, such as one with a `"`. Then the command is a fixed text with a placeholder, so
 * a hook never fails for an unusual plugin folder.
 */
export function programCommands(programPath: string): { enroll: string } {
	try {
		return { enroll: enrollCommand(programPath) };
	} catch {
		return FALLBACK;
	}
}
