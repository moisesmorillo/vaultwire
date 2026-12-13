/**
 * Fake Claude Code parent for the bundle tests. The test runs it through a symlink to `node`
 * named `claude`, so each bundle that it starts finds it as the nearest Claude Code process.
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
		const child = spawn("node", step.args, { stdio: ["pipe", "pipe", "pipe"] });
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
