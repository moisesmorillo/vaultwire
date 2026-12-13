/**
 * Fake Codex parent for the bundle tests. The test starts it below a process that the process
 * table shows as `codex`. Argument: a JSON plan `{ steps: [{ args, input?, lines?, responses? }] }`.
 * Each step starts `node <args>` through `/bin/sh -c`, as Codex starts a hook command. It
 * writes `input` (then closes standard input) or `lines`, and waits for the exit, or for
 * `responses` JSON-RPC responses and then stops the child. Output: JSON
 * `{ results: [{ status, stdout }] }` on standard output.
 */
import { spawn } from "node:child_process";

const plan = JSON.parse(process.argv[2] ?? "{}");
const results = [];
for (const step of plan.steps ?? []) results.push(await runStep(step));
process.stdout.write(JSON.stringify({ results }));

/** Run one step and resolve with its exit status and standard output. */
function runStep(step) {
	return new Promise((resolve) => {
		const quoted = step.args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`);
		const child = spawn(
			"/bin/sh",
			["-c", `node ${quoted.join(" ")}; exit $?`],
			{
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		let stdout = "";
		const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
			const answered = stdout
				.split("\n")
				.filter((line) => line.includes('"id"')).length;
			if (step.responses !== undefined && answered >= step.responses)
				child.kill("SIGTERM");
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stdout });
		});
		if (step.lines !== undefined)
			for (const line of step.lines) child.stdin.write(`${line}\n`);
		else child.stdin.end(step.input ?? "");
	});
}
