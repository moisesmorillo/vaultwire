/**
 * Host packages call {@link runCli} for Vaultwire commands and native memory settings.
 * The commands print no token and no candidate text.
 * @packageDocumentation
 */
import { activeBinding } from "@memory-core/binding";
import { disconnect } from "@memory-core/disconnect";
import { enroll, normalizeOrigin } from "@memory-core/enroll";
import { flushStaged } from "@memory-core/flush";
import { importCount } from "@memory-core/import";
import { nativeMemory } from "@memory-core/native-memory";
import { enrollCommand } from "@memory-core/program";
import { resolveRepository } from "@memory-core/repository";
import type { MemoryRuntime } from "@memory-core/runtime";
import { sessionWrittenAt } from "@memory-core/session";
import { listStaged, listUnresolved, stagingKeys } from "@memory-core/staging";
import { ensureConfig } from "@memory-core/store";

/** Output channel of the commands. */
export interface CliOutput {
	/** Write one line for the user. */
	print(line: string): void;
}

/**
 * Ask the user one question and return the typed line, or `undefined` when the user gives none,
 * for example when the input ends. A signal selects private input and cancels the pending read.
 */
export type Question = (
	text: string,
	signal?: AbortSignal,
) => Promise<string | undefined>;

/** Where one command runs and how it speaks with the user. */
export interface CliContext {
	/** Working directory, which selects the repository. */
	cwd: string;
	/** Output channel of the command. */
	output: CliOutput;
	/** Question to the user. Absent without a terminal, so the command asks nothing. */
	ask?: Question;
	/** Absolute path of the program bundle, for the command lines that the program prints. */
	program?: string;
}

/** Usage text. */
const USAGE = [
	"Usage: vaultwire-memory <command>",
	"  enroll [--origin <https-origin>]   Bind this repository after browser consent.",
	"  status                             Show the binding, local captures and imports.",
	"  native-memory status|off|on [--host claude|codex|pi]",
	"                                     Show or change the native memory settings.",
	"  disconnect                         Remove the local grant and revoke it.",
	"  flush [--all]                      Send the staged candidates of ended sessions.",
	"                                     --all also sends sessions active in the last 5 minutes.",
].join("\n");

/**
 * A session whose core state changed within this many milliseconds can still be live in its
 * host, so `flush` skips it unless `--all` is given: 5 minutes.
 */
export const RECENT_SESSION_MS = 5 * 60_000;

/** Value of `--name <value>` in `args`, or `undefined`. */
function option(args: readonly string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

/** Enroll command of `program`, or of the program on `PATH` when the path needs a shell escape. */
function ownEnrollCommand(program: string | undefined): string {
	try {
		return enrollCommand(program);
	} catch {
		return enrollCommand();
	}
}

/**
 * Service address for the first enrollment on this computer, or `null` after it told the user
 * why there is none. It asks one time. A host name without a scheme means HTTPS. The enrollment
 * stores the address, so the next repository needs no question.
 */
async function askAddress(context: CliContext): Promise<string | null> {
	const answer = (
		await context.ask?.(
			"Address of your Vaultwire service, such as https://vaultwire.example.com: ",
		)
	)?.trim();
	if (!answer) {
		context.output.print(
			"This computer has no Vaultwire address yet. Run this command with your address:",
		);
		context.output.print(
			`${ownEnrollCommand(context.program)} --origin https://YOUR-VAULTWIRE-ADDRESS`,
		);
		return null;
	}
	const origin = normalizeOrigin(
		answer.includes("://") ? answer : `https://${answer}`,
	);
	if (origin === null)
		context.output.print(
			"Enrollment refused: the address must start with https:// and have no path after the host.",
		);
	return origin;
}

/**
 * Run one command and return the exit code: 0 on success, 1 on a refusal, 2 on bad usage.
 *
 * `flush` skips each key whose core state changed within {@link RECENT_SESSION_MS}, because a
 * live host session can still own it. It prints the count of skipped keys. `flush --all` sends
 * every key.
 *
 * @param args - Arguments after the program name.
 * @param context - Working directory, output, and the optional question and program path.
 */
export async function runCli(
	args: readonly string[],
	runtime: MemoryRuntime,
	context: CliContext,
): Promise<number> {
	const { output, cwd } = context;
	switch (args[0]) {
		case "native-memory": {
			const code = await nativeMemory(args.slice(1), output, process.env);
			if (code === 2) output.print(USAGE);
			return code;
		}
		case "enroll": {
			let origin = option(args, "--origin");
			if (
				origin === undefined &&
				(await ensureConfig(runtime)).origin === undefined
			) {
				const repository = await resolveRepository(cwd);
				if (!repository.ok) {
					output.print(`Enrollment refused: ${repository.reason}.`);
					return 1;
				}
				const address = await askAddress(context);
				if (address === null) return 1;
				origin = address;
			}
			const { ask } = context;
			const result = await enroll(runtime, {
				cwd,
				origin,
				onAuthorizeUrl: (url) => {
					output.print(`Open this page to approve: ${url}`);
					if (ask)
						output.print(
							"Browser on another device? After approval it shows a page that does not load. Paste the address of that page here and press Enter. The text does not show.",
						);
				},
				pastedCallback: ask
					? (signal, retry) => {
							if (retry)
								output.print(
									"Invalid address. Paste the callback address again.",
								);
							return ask("", signal);
						}
					: undefined,
			});
			if (result.status === "enrolled") {
				output.print(
					`Enrolled ${result.scope_label}. Memory hooks are active.`,
				);
				if (result.previous_grant === "revocation_pending")
					output.print(
						"The old grant is not revoked. Revoke it in the owner console.",
					);
				return 0;
			}
			output.print(`Enrollment refused: ${result.reason}.`);
			if (result.new_grant === "revocation_pending")
				output.print(
					"The new grant is not revoked. Revoke it in the owner console.",
				);
			return 1;
		}
		case "status": {
			const active = await activeBinding(runtime, cwd);
			output.print(
				active.ok
					? `Bound: ${active.binding.scope_label} at ${active.binding.origin}.`
					: `Not active: ${active.reason}.`,
			);
			const pending = importCount(runtime, active);
			let staged = 0;
			for (const key of await stagingKeys(runtime))
				staged += (await listStaged(runtime, key)).length;
			output.print(
				`Captures that wait on this machine: ${staged}. Unresolved: ${(await listUnresolved(runtime)).length}.`,
			);
			const imports = await pending;
			if (imports === "unavailable")
				output.print("Import items: no answer from the service.");
			if (active.ok && typeof imports === "number") {
				const link =
					imports > 0
						? ` Publish them at ${active.binding.origin}/owner/memory.`
						: "";
				output.print(
					`Import items that wait for your approval: ${imports}.${link}`,
				);
			}
			return 0;
		}
		case "disconnect": {
			const report = await disconnect(runtime, { cwd });
			output.print(
				`${report.local}, ${report.remote}, ${report.removed_candidates} staged removed.`,
			);
			if (report.remote === "remote_revocation_pending")
				output.print(
					"Revoke the grant in the owner console if it stays listed.",
				);
			return report.local === "local_disconnected" ? 0 : 1;
		}
		case "flush": {
			const all = args.includes("--all");
			let skipped = 0;
			for (const key of await stagingKeys(runtime)) {
				const writtenAt = await sessionWrittenAt(runtime, key).catch(
					() => undefined,
				);
				if (
					!all &&
					writtenAt !== undefined &&
					runtime.now() - writtenAt < RECENT_SESSION_MS
				) {
					if ((await listStaged(runtime, key)).length > 0) skipped += 1;
					continue;
				}
				const report = await flushStaged(
					runtime,
					{ sessionKey: key, hostSessionId: "cli-flush", cwd },
					{ budgetMs: 10_000 },
				);
				if (report.message) output.print(report.message);
			}
			if (skipped > 0)
				output.print(
					skipped === 1
						? "Skipped 1 session active in the last 5 minutes. Run flush --all to send it too."
						: `Skipped ${skipped} sessions active in the last 5 minutes. Run flush --all to send them too.`,
				);
			return 0;
		}
		default:
			output.print(USAGE);
			return 2;
	}
}
