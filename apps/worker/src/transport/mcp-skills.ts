import {
	memorySkillFiles,
	SkillCatalog,
	type SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import vaultwireFailuresText from "@worker/../skills/vaultwire/references/failures.md";
import vaultwireSkillText from "@worker/../skills/vaultwire/SKILL.md";

/**
 * Catalog key of the skill entry file. The SDK serves it at `skill://vaultwire/SKILL.md`.
 * The folder name equals the skill `name`, as the Agent Skills format requires.
 */
const VAULTWIRE_SKILL_FILE = "vaultwire/SKILL.md";

/**
 * Catalog key of the failure and recovery reference. The SDK serves it at
 * `skill://vaultwire/references/failures.md`, and clients load it on demand from the skill link.
 */
const VAULTWIRE_FAILURES_FILE = "vaultwire/references/failures.md";

/** Content-free log line for a skill catalog that did not load. It holds no message, path, or text. */
const SKILLS_UNAVAILABLE_LOG = JSON.stringify({
	event: "mcp_skills_unavailable",
});

/**
 * Resolve the optional skills extension for one modern `/mcp` server, or undefined when the
 * server serves tools only. `handleMcpHttp` takes it as an injection seam for tests.
 */
export type SkillsResolver = () => Promise<SkillsExtension | undefined>;

/** Write the one content-free `mcp_skills_unavailable` line. It never includes error text. */
export function logMcpSkillsUnavailable(): void {
	console.error(SKILLS_UNAVAILABLE_LOG);
}

/**
 * Build a strict skill catalog from in-memory skill files and fail open.
 * `files` maps catalog paths such as `vaultwire/SKILL.md` to file text. The default is the
 * bundled text of `apps/worker/skills/vaultwire/SKILL.md` and
 * `apps/worker/skills/vaultwire/references/failures.md`, so the served files and the repository
 * files cannot drift. Strict loading turns each skill problem into a load failure. On any
 * failure, the promise resolves to undefined and writes exactly one `console.error` line
 * `{"event":"mcp_skills_unavailable"}` without the error text, so skills stay optional and
 * tools keep working. The promise never rejects.
 */
export async function loadVaultwireSkills(
	files: Record<string, string> = {
		[VAULTWIRE_SKILL_FILE]: vaultwireSkillText,
		[VAULTWIRE_FAILURES_FILE]: vaultwireFailuresText,
	},
): Promise<SkillsExtension | undefined> {
	try {
		return await SkillCatalog.load(memorySkillFiles(files), { strict: true });
	} catch {
		logMcpSkillsUnavailable();
		return undefined;
	}
}

/** Isolate-wide catalog load. Set on the first modern request and kept for the isolate life. */
let isolateSkills: Promise<SkillsExtension | undefined> | undefined;

/**
 * Return the bundled Vaultwire skill catalog, loaded once per isolate.
 * The bundled text cannot change inside one isolate, so the isolate also keeps a failed load:
 * the failure log appears once per isolate, and later requests serve tools without skills.
 * A new deployment or a new isolate loads the catalog again.
 */
export const vaultwireSkills: SkillsResolver = () => {
	isolateSkills ??= loadVaultwireSkills();
	return isolateSkills;
};
