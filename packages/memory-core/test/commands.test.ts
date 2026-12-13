import { classifyTestRun, exitStatusCanBeMasked } from "@memory-core/commands";
import { describe, expect, it } from "vitest";

describe("exitStatusCanBeMasked", () => {
	it.each([
		"bun run test",
		"cd packages/x && bun run test",
		"bun run test 2>&1",
		"bun run test &> out.log",
		"bun run test >&2",
		"echo 'a|b;c&d'",
		'echo "a || b"',
		"echo a\\|b",
		"FOO=1 bun run test",
		"cd packages/x && FOO=1 bun run test",
		"[ a != b ] && bun run test",
		"echo '$(x)' 'a`b`' '<(x)'",
		"set -o pipefail && bun run test | tail -5",
		"set -o pipefail && bun run test | tee out.log",
		"set -o pipefail && bun run test | cat",
		"set -o pipefail && bun run test | tee out.log | tail -5",
		"env FOO=1 bun run test",
	])("keeps %s", (command) => {
		expect(exitStatusCanBeMasked(command)).toBe(false);
	});

	it.each([
		"bun run test | tee out.log",
		"bun run test |& tee out.log",
		"bun run test || true",
		"bun run test; true",
		"bun run test &",
		"bun run test & wait",
		"bun run test\ntrue",
		"(bun run test | tee out.log)",
		"bun run test --filter $(ls | head -1)",
		"! bun run test",
		"FOO=1 ! bun run test",
		"bun run test --filter $(echo x)",
		'bun run test "$(echo x)"',
		"bun run test `echo x`",
		'bun run test "`echo x`"',
		"diff <(bun run test) out.txt",
		"bun run test > >(tee out.log)",
		"bun run test $'\\x3b'",
		"set -o pipefail; bun run test | tail -5",
		"set -euo pipefail && bun run test | tee out.log",
		"set -o pipefail && bun run test | tail -5; true",
		"set -o pipefail; bun run test || true",
		"set -e; bun run test | tail -5",
		"bun run test | tail -5; set -o pipefail",
		"set -o pipefail && bun run test | head -5",
		"set -o pipefail && bun run test | grep -q ok",
		"set -o pipefail && bun run test | tail -5 | head -1",
		"set -o pipefail && bun run test | sort",
	])("refuses %s", (command) => {
		expect(exitStatusCanBeMasked(command)).toBe(true);
	});
});

describe("classifyTestRun test runner allowlist", () => {
	it.each([
		"bun run test",
		"bun test",
		"bunx vitest run",
		"npm test",
		"npm run test -- --grep parse",
		"npx vitest run",
		"pnpm test",
		"yarn test",
		"node --test",
		"deno test",
		"vitest run",
		"jest",
		"pytest -q",
		"python -m pytest",
		"python3 -m pytest tests",
		"go test ./...",
		"cargo test",
		"make test",
		"gradle test",
		"./gradlew test",
		"mvn test",
		"dotnet test",
		"rspec",
		"bundle exec rspec",
		"mix test",
		"swift test",
		"ctest",
		"FOO=1 bun run test",
		"env FOO=1 bun run test",
		"cd packages/x && bun run test",
		"bun run build && bun run test",
		"set -o pipefail && bun run test | tail -5",
		"cd packages/x && set -o pipefail && bun run test | tee out.log",
	])("accepts %s", (command) => {
		expect(classifyTestRun({ command, outcome: "pass" })).toBeNull();
	});

	it.each([
		"echo ok",
		"true",
		"time bun run test",
		"timeout 60 bash -c 'bun run test'",
		"command bash -c 'bun run test'",
		"builtin eval 'bun run test'",
		"nice sh -c 'bun run test'",
		"sudo sh -c 'bun run test'",
		"nohup sh -c 'bun run test'",
		"time sh -c 'bun run test'",
		"busybox sh -c 'bun run test'",
		"sh -c 'bun run test; true'",
		"bash -c 'bun run test'",
		"/bin/zsh -c 'bun run test'",
		"dash -c 'bun run test'",
		"ksh -c 'bun run test'",
		"fish -c 'bun run test'",
		"eval 'bun run test || true'",
		"exec bun run test",
		"setsid bun run test",
		"xargs bun run test",
		"coproc bun run test",
		"env -S 'bun run test'",
		"env --split-string='bun run test'",
		"env FOO=1 bash -c 'bun run test'",
		"cd packages/x && bash -c 'bun run test'",
		"cd a && cd b && bun run test",
		"FOO=1 eval 'bun run test'",
		"bun run test && echo done",
		'node -e "process.exit(0)"',
		"node --test --eval 'process.exit(0)'",
		"bun -e 'process.exit(0)'",
		"bun --eval 'process.exit(0)'",
		"npx -c 'true'",
		"npm exec --call 'true'",
		"bunx sh -c 'true'",
		"bundle exec bash -c 'true'",
		"python -m http.server",
		"python -c 'print(1)'",
		"deno eval 'Deno.exit(0)'",
		"go run main.go",
		"set -o pipefail && echo ok | tail -1",
	])("refuses %s", (command) => {
		expect(classifyTestRun({ command, outcome: "pass" })).toBe(
			"not_a_test_runner",
		);
	});

	it("keeps the mask reason before the runner check", () => {
		expect(
			classifyTestRun({ command: "bun run test || true", outcome: "pass" }),
		).toBe("masked_exit_status");
		expect(
			classifyTestRun({ command: "echo ok | tee x", outcome: "pass" }),
		).toBe("masked_exit_status");
	});
});
