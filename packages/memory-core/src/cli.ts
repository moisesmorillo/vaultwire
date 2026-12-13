/**
 * Command surface of the `vaultwire-memory` program: `enroll`, `status`, `disconnect` and
 * `flush`. Host packages bundle a small entry that calls {@link runCli}. The commands print
 * no token and no candidate text.
 * @packageDocumentation
 */
import { activeBinding } from "@memory-core/binding";
import { disconnect } from "@memory-core/disconnect";
import { enroll } from "@memory-core/enroll";
import { flushStaged } from "@memory-core/flush";
import type { MemoryRuntime } from "@memory-core/runtime";
import { sessionWrittenAt } from "@memory-core/session";
import { listStaged, listUnresolved, stagingKeys } from "@memory-core/staging";

/** Output channel of the commands. */
export interface CliOutput {
	/** Write one line for the user. */
	print(line: string): void;
}

/** Usage text. */
const USAGE = [
	"Usage: vaultwire-memory <command>",
	"  enroll [--origin <https-origin>]   Bind this repository after browser consent.",
	"  status                             Show the binding and the staged counts.",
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

/**
 * Run one command and return the exit code: 0 on success, 1 on a refusal, 2 on bad usage.
 *
 * `flush` skips each key whose core state changed within {@link RECENT_SESSION_MS}, because a
 * live host session can still own it. It prints the count of skipped keys. `flush --all` sends
 * every key.
 *
 * @param args - Arguments after the program name.
 * @param context - Working directory, which selects the repository, and the output channel.
 */
export async function runCli(
	args: readonly string[],
	runtime: MemoryRuntime,
	context: { cwd: string; output: CliOutput },
): Promise<number> {
	const { output, cwd } = context;
	switch (args[0]) {
		case "enroll": {
			const result = await enroll(runtime, {
				cwd,
				origin: option(args, "--origin"),
				onAuthorizeUrl: (url) =>
					output.print(`Open this page to approve: ${url}`),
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
			let staged = 0;
			for (const key of await stagingKeys(runtime))
				staged += (await listStaged(runtime, key)).length;
			output.print(
				`Staged: ${staged}. Unresolved: ${(await listUnresolved(runtime)).length}.`,
			);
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
