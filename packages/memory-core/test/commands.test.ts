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
	])("refuses %s", (command) => {
		expect(exitStatusCanBeMasked(command)).toBe(true);
	});
});
