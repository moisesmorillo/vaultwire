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
	"  flush                              Send the staged candidates of every session.",
].join("\n");

/** Value of `--name <value>` in `args`, or `undefined`. */
function option(args: readonly string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Run one command and return the exit code: 0 on success, 1 on a refusal, 2 on bad usage.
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
			for (const key of await stagingKeys(runtime)) {
				const report = await flushStaged(
					runtime,
					{ sessionKey: key, hostSessionId: "cli-flush", cwd },
					{ budgetMs: 10_000 },
				);
				if (report.message) output.print(report.message);
			}
			return 0;
		}
		default:
			output.print(USAGE);
			return 2;
	}
}
