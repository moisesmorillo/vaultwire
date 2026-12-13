import { exitStatusCanBeMasked } from "@memory-core/commands";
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
		"set -o pipefail; bun run test | tail -5",
		"set -euo pipefail && bun run test | tee out.log",
		"env FOO=1 bun run test",
		"bunx shx echo ok",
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
		"sh -c 'bun run test; true'",
		"bash -c 'bun run test'",
		"/bin/zsh -c 'bun run test'",
		"dash -c 'bun run test'",
		"eval 'bun run test || true'",
		"trap 'exit 0' EXIT && bun run test",
		"exec bun run test",
		"setsid bun run test",
		"xargs bun run test < files.txt",
		"env -S 'bun run test'",
		"env --split-string='bun run test'",
		"env FOO=1 bash -c 'bun run test'",
		"cd packages/x && bash -c 'bun run test'",
		"FOO=1 eval 'bun run test'",
		"set -o pipefail; bun run test | tail -5; true",
		"set -o pipefail; bun run test || true",
		"set -e; bun run test | tail -5",
		"bun run test | tail -5; set -o pipefail",
	])("refuses %s", (command) => {
		expect(exitStatusCanBeMasked(command)).toBe(true);
	});
});
