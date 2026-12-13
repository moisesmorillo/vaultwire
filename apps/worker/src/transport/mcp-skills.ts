import {
	memorySkillFiles,
	SkillCatalog,
	type SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import vaultwireSkillText from "@worker/../skills/vaultwire/SKILL.md";

/**
 * Catalog key of the one served skill file. The SDK serves it at `skill://vaultwire/SKILL.md`.
 * The folder name equals the skill `name`, as the Agent Skills format requires.
 */
const VAULTWIRE_SKILL_FILE = "vaultwire/SKILL.md";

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
 * bundled `apps/worker/skills/vaultwire/SKILL.md` text, so the served file and the repository
 * file cannot drift. Strict loading turns each skill problem into a load failure. On any
 * failure, the promise resolves to undefined and writes exactly one `console.error` line
 * `{"event":"mcp_skills_unavailable"}` without the error text, so skills stay optional and
 * tools keep working. The promise never rejects.
 */
export async function loadVaultwireSkills(
	files: Record<string, string> = {
		[VAULTWIRE_SKILL_FILE]: vaultwireSkillText,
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
