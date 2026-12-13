/**
 * Fake Claude Code parent for the bundle tests. The test runs it through a symlink to `node`
 * named `claude`. Like Claude Code, it sets `CLAUDE_PID` to its own PID in each child. On
 * macOS, `ps` shows it as `claude`. On Linux, Node renames its main thread to `MainThread`, so
 * the hook finds it through `CLAUDE_PID` and the MCP server through the session state file.
 * Argument: a JSON plan `{ steps: [{ args, input?, lines?, responses? }] }`. Each step starts
 * `node <args>` as a child, writes `input` (then closes standard input) or `lines`, and waits
 * for the exit, or for `responses` JSON-RPC responses and then stops the child. Output: JSON
 * `{ pid, results: [{ status, stdout }] }` on standard output.
 */
import { spawn } from "node:child_process";

const plan = JSON.parse(process.argv[2] ?? "{}");
const results = [];
for (const step of plan.steps ?? []) results.push(await runStep(step));
process.stdout.write(JSON.stringify({ pid: process.pid, results }));

/** Run one step and resolve with its exit status and standard output. */
function runStep(step) {
	return new Promise((resolve) => {
		const child = spawn("node", step.args, {
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env, CLAUDE_PID: String(process.pid) },
		});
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
