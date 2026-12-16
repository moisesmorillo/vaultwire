/**
 * Commands of the `vaultwire-memory` program that a host shows to the user, for example in the
 * enroll notice. Every host builds them here, so all hosts name the same commands.
 * @packageDocumentation
 */

/** Program name when it is on `PATH`, as in a checkout with the core bin linked. */
const PROGRAM_NAME = "vaultwire-memory";

/** Program paths that fit in double quotes of a POSIX shell without any escape. */
const SAFE_PROGRAM_PATH = /^\/[^"$`\\\n]*$/;

/**
 * Exact package version, such as `name@1.2.3`, that the build of the published package puts in
 * its bundles. It is absent in a checkout. A released package is the only place that sets it.
 */
declare const VAULTWIRE_MEMORY_PACKAGE: string | undefined;

/**
 * Version of the published package that holds this code, or `0.0.0` in a checkout. The MCP
 * servers report it.
 */
export function packageVersion(): string {
	return typeof VAULTWIRE_MEMORY_PACKAGE === "string"
		? VAULTWIRE_MEMORY_PACKAGE.slice(
				VAULTWIRE_MEMORY_PACKAGE.lastIndexOf("@") + 1,
			)
		: "0.0.0";
}

/**
 * Command line of one program command. In a published package, `npx` with the exact version, so
 * the command is short and runs the same code as the plugin. In a checkout without `program`,
 * the program on `PATH`. With `program`, the absolute path of a host program bundle, run with
 * `node` in double quotes.
 * Throws for a relative path, or a path with `"`, `$`, a backquote, a backslash or a line break.
 */
function programCommand(command: string, program?: string): string {
	if (typeof VAULTWIRE_MEMORY_PACKAGE === "string")
		return `npx -y ${VAULTWIRE_MEMORY_PACKAGE} ${command}`;
	if (program === undefined) return `${PROGRAM_NAME} ${command}`;
	if (!SAFE_PROGRAM_PATH.test(program))
		throw new Error(
			"The program path must be absolute and need no shell escape.",
		);
	return `node "${program}" ${command}`;
}

/**
 * Enroll command that a host shows: `vaultwire-memory enroll`, or `node "<program>" enroll`
 * for the absolute path of a host program bundle. A published package gives `npx` instead. See
 * {@link programCommand} for the path rule.
 */
export function enrollCommand(program?: string): string {
	return programCommand("enroll", program);
}

/**
 * Flush command that a host shows: `vaultwire-memory flush`, or `node "<program>" flush` for
 * the absolute path of a host program bundle. A published package gives `npx` instead. See {@link programCommand} for the path rule.
 */
export function flushCommand(program?: string): string {
	return programCommand("flush", program);
}

/** Enroll command of the program on `PATH`, the default of the enroll notice. */
export const DEFAULT_ENROLL_COMMAND = enrollCommand();
