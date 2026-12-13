/**
 * Fake Codex parent for the bundle tests. The test starts it below a process that the process
 * table shows as `codex`. Argument: a JSON plan `{ steps: [{ args, input?, lines?, responses? }] }`.
 * Each step starts `node <args>` through `/bin/sh -c`, as Codex starts a hook command. It
 * writes `input` (then closes standard input) or `lines`, and waits for the exit, or for
 * `responses` JSON-RPC responses and then stops the child. An item of `lines` can also be
 * `{ awaitResponses: n }`, which waits for `n` responses, or `{ step }`, which runs one nested
 * step to its end while the child runs. Output: JSON `{ results: [{ status, stdout, nested? }] }`
 * on standard output.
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
		const nested = [];
		const waiters = [];
		const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
		/** Number of JSON-RPC responses so far. */
		const answered = () =>
			stdout.split("\n").filter((line) => line.includes('"id"')).length;
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
			for (const waiter of waiters.splice(0)) waiter();
			if (step.responses !== undefined && answered() >= step.responses)
				child.kill("SIGTERM");
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve(
				nested.length > 0 ? { status, stdout, nested } : { status, stdout },
			);
		});
		if (step.lines !== undefined) void writeLines(step.lines);
		else child.stdin.end(step.input ?? "");

		/** Write `lines` in order, with the waits and nested steps that they name. */
		async function writeLines(lines) {
			for (const line of lines) {
				if (typeof line === "string") child.stdin.write(`${line}\n`);
				else if (line.step !== undefined) nested.push(await runStep(line.step));
				else
					while (answered() < line.awaitResponses)
						await new Promise((wake) => waiters.push(wake));
			}
		}
	});
}
