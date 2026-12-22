/** Host settings only. This command never opens a native memory store. */
import { randomUUID } from "node:crypto";
import {
	lstat,
	open,
	readFile,
	realpath,
	rename,
	stat,
	unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CliOutput } from "@memory-core/cli";

/** Status reads the current state without migration or normalization. */
type Action = "status" | "off" | "on";

/** Omit replacement text for a read or a setting that already matches. */
interface Setting {
	state: "on" | "off";
	replacement?: string;
}

/** Refuse unknown shapes instead of replacing a host configuration with defaults. */
function refuse(): never {
	throw new Error("Unsupported host settings");
}

/** Split valid JSON at outer commas. Keep key order and numbers that exceed JavaScript precision. */
function claudeFields(source: string): string[] {
	const fields: string[] = [];
	let depth = 0;
	let start = 0;
	for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/g)) {
		switch (token[0]) {
			case "{":
			case "[":
				depth++;
				break;
			case "}":
			case "]":
				depth--;
				break;
			case ",":
				if (depth === 0) {
					fields.push(source.slice(start, token.index).trim());
					start = token.index + 1;
				}
				break;
		}
	}
	const last = source.slice(start).trim();
	if (last) fields.push(last);
	return fields.filter((field) => {
		const name = field.match(/^"(?:[^"\\]|\\.)*"/)?.[0] ?? refuse();
		return JSON.parse(name) !== "autoMemoryEnabled";
	});
}

/** An absent Claude flag selects the host default. Only off needs an explicit override. */
function claudeSettings(text: string | undefined, action: Action): Setting {
	const settings = JSON.parse(text ?? "{}");
	if (!settings || typeof settings !== "object" || Array.isArray(settings))
		refuse();
	const flag = settings.autoMemoryEnabled;
	if (flag !== undefined && typeof flag !== "boolean") refuse();
	const state = flag === false ? "off" : "on";
	if (action === "status" || action === state) return { state };
	const source = text ?? "{}\n";
	const fields = claudeFields(source.trim().slice(1, -1));
	if (action === "off") fields.push('"autoMemoryEnabled": false');
	const newline = source.includes("\r\n") ? "\r\n" : "\n";
	const suffix = source.endsWith("\n") ? newline : "";
	const body = fields.length
		? `${newline}  ${fields.join(`,${newline}  `)}${newline}`
		: "";
	return { state: action, replacement: `{${body}}${suffix}` };
}

/** Only these direct children of the memories table control native Codex memory. */
const keys = ["generate_memories", "use_memories"];

/** A byte-preserving edit uses source string offsets, not parsed and serialized TOML. */
interface Span {
	start: number;
	end: number;
}

/**
 * Read the TOML subset used by Codex. Skip quoted text, arrays and inline tables as values
 * so their contents cannot select a settings table. Refuse unsupported syntax before a write.
 */
function codexSettings(text = "", action: Action): Setting {
	let cursor = 0;
	/** Consume a token only at the current position. All token patterns are sticky. */
	function take(pattern: RegExp): string | undefined {
		pattern.lastIndex = cursor;
		const match = pattern.exec(text);
		if (!match) return undefined;
		cursor = pattern.lastIndex;
		return match[0];
	}
	/** Keep quoted path segments distinct from dotted keys. */
	function path(): string[] {
		const parts: string[] = [];
		do {
			const key = take(/[\w-]+|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'/y) ?? refuse();
			parts.push(
				key.startsWith('"')
					? JSON.parse(key)
					: key.startsWith("'")
						? key.slice(1, -1)
						: key,
			);
			take(/[ \t]*/y);
		} while (take(/\.[ \t]*/y));
		return parts;
	}
	/** Skip comments and line breaks only between statements or array items. */
	function space(): void {
		take(/(?:[ \t\r\n]|#[^\r\n]*)*/y);
	}
	/** Validate one value and leave the cursor before trailing spaces and comments. */
	function value(): void {
		if (take(/\[/y)) {
			space();
			while (!take(/\]/y)) {
				value();
				space();
				if (take(/\]/y)) break;
				take(/,/y) ?? refuse();
				space();
			}
			return;
		}
		if (take(/\{[ \t]*/y)) {
			if (take(/\}/y)) return;
			do {
				path();
				take(/=[ \t]*/y) ?? refuse();
				value();
				take(/[ \t]*/y);
			} while (take(/,[ \t]*/y));
			take(/\}/y) ?? refuse();
			return;
		}
		if (take(/"""(?:[^"\\]|\\[\s\S]|"(?!""))*"""|'''[\s\S]*?'''/y)) return;
		const quoted = take(/"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'/y);
		if (quoted) {
			if (quoted.startsWith('"')) JSON.parse(quoted);
			return;
		}
		take(
			/true|false|[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?/y,
		) ?? refuse();
	}
	const values = new Map<string, Span>();
	const seen = new Set<string>();
	let table: string[] = [];
	let insertion: number | undefined;
	let inMemories = false;
	while (cursor < text.length) {
		space();
		if (cursor === text.length) break;
		if (take(/\[/y)) {
			const array = take(/\[/y);
			take(/[ \t]*/y);
			table = path();
			take(array ? /\]\]/y : /\]/y) ?? refuse();
			inMemories = table.length === 1 && table[0] === "memories";
			if (inMemories && (array || insertion !== undefined)) refuse();
			if (table[0] === "memories" && table[1] && keys.includes(table[1]))
				refuse();
			const id = JSON.stringify(table);
			if (array) seen.clear();
			if (seen.has(id)) refuse();
			seen.add(id);
		} else {
			const name = path();
			const id = JSON.stringify([...table, ...name]);
			if (seen.has(id)) refuse();
			seen.add(id);
			if (table.length === 0 && name[0] === "memories") refuse();
			take(/=[ \t]*/y) ?? refuse();
			const start = cursor;
			value();
			const key = name[0];
			if (inMemories && key && keys.includes(key)) {
				if (
					name.length !== 1 ||
					!["true", "false"].includes(text.slice(start, cursor))
				)
					refuse();
				values.set(key, { start, end: cursor });
			}
		}
		take(/[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/y) ?? refuse();
		if (inMemories) insertion = cursor;
	}
	const spans = [...values.values()];
	const state =
		spans.length === keys.length &&
		spans.every(({ start, end }) => text.slice(start, end) === "false")
			? "off"
			: "on";
	if (action === "status" || state === action) return { state };
	const enabled = String(action === "on");
	const newline = text.includes("\r\n") ? "\r\n" : "\n";
	const at = insertion ?? text.length;
	const lines = keys
		.filter((key) => !values.has(key))
		.map((key) => `${key} = ${enabled}`);
	if (insertion === undefined) lines.unshift("[memories]");
	let replacement = text;
	if (lines.length) {
		const prefix = at && text[at - 1] !== "\n" ? newline : "";
		replacement =
			text.slice(0, at) +
			prefix +
			lines.join(newline) +
			newline +
			text.slice(at);
	}
	for (const { start, end } of spans.reverse())
		replacement =
			replacement.slice(0, start) + enabled + replacement.slice(end);
	return { state: action, replacement };
}

/** Only an absent path counts as missing. Propagate access and other file errors. */
function missing(error: NodeJS.ErrnoException): undefined {
	if (error.code !== "ENOENT") throw error;
	return undefined;
}

/** Replace the resolved target, not its link. Never change the host directory mode. */
async function replace(
	path: string,
	content: string,
	mode: number,
	original: Buffer | undefined,
): Promise<void> {
	const temp = `${path}.${randomUUID()}.tmp`;
	const handle = await open(temp, "wx", 0o600);
	try {
		try {
			await handle.writeFile(content);
			await handle.chmod(mode);
		} finally {
			await handle.close();
		}
		const current = await lstat(path).catch(missing);
		if (
			original
				? !current?.isFile() || !original.equals(await readFile(path))
				: current
		)
			refuse();
		await rename(temp, path);
	} catch (error) {
		await unlink(temp);
		throw error;
	}
}

/** A missing file uses host defaults. A dangling link or non-file target is not a default. */
async function configure(
	host: "claude" | "codex",
	folder: string,
	action: Action,
): Promise<string> {
	const directory = await stat(folder).catch(missing);
	if (!directory) return "not installed";
	if (!directory.isDirectory()) refuse();
	const file = join(
		folder,
		host === "claude" ? "settings.json" : "config.toml",
	);
	const entry = await lstat(file).catch(missing);
	const target = entry ? await realpath(file) : file;
	const info = entry ? await stat(target) : undefined;
	if (info && !info.isFile()) refuse();
	const bytes = info ? await readFile(target) : undefined;
	const text =
		bytes &&
		new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	const setting =
		host === "claude"
			? claudeSettings(text, action)
			: codexSettings(text, action);
	if (setting.replacement !== undefined)
		await replace(
			target,
			setting.replacement,
			info ? info.mode & 0o7777 : 0o600,
			bytes,
		);
	return setting.state;
}

/** Validate all arguments before file access. A refusal does not skip the next host. */
export async function nativeMemory(
	args: readonly string[],
	output: CliOutput,
	env: NodeJS.ProcessEnv,
): Promise<number> {
	const [action, option, selected] = args;
	if (action !== "status" && action !== "on" && action !== "off") return 2;
	if (
		args.length !== 1 &&
		(args.length !== 3 ||
			option !== "--host" ||
			(selected !== "claude" && selected !== "codex" && selected !== "pi"))
	)
		return 2;
	let code = 0;
	for (const host of ["claude", "codex", "pi"] as const) {
		if (selected && selected !== host) continue;
		if (host === "pi") {
			output.print("Pi: no native memory");
			continue;
		}
		const label = host === "claude" ? "Claude Code" : "Codex";
		const folder =
			host === "claude"
				? env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")
				: env.CODEX_HOME || join(homedir(), ".codex");
		try {
			output.print(`${label}: ${await configure(host, folder, action)}`);
		} catch {
			output.print(`${label}: refused`);
			code = 1;
		}
	}
	if (action !== "status") output.print("The change applies to new sessions.");
	return code;
}
