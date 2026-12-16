/**
 * Forty synthetic failed commands for the precision test of recall during work, and the
 * synthetic project facts that they search. Twenty failures have one matching fact. Twenty
 * have none, with common codes, empty searches and stack traces of other code.
 * @packageDocumentation
 */

/** Synthetic fact `index` with its condition and conclusion. */
function fact(index: number, condition: string, conclusion: string) {
	const memory_id = `0193b2c4-1a2b-7abc-8def-0123456780${index.toString(16).padStart(2, "0")}`;
	return { memory_id, condition, conclusion };
}

/** Synthetic project facts. */
export const FACTS = [
	fact(0, "When ERR_VALVE_SHUT stops a build", "Start the valve daemon."),
	fact(
		1,
		"When PaymentRefusedError appears in checkout",
		"Rotate the sandbox card.",
	),
	fact(2, "When LedgerLockedError is thrown", "Close the other ledger first."),
	fact(3, "When TestParsesRemote fails", "Set the fixture remote."),
	fact(4, "When test_quota_resets fails", "Freeze the clock at noon."),
	fact(5, "When TS2339 names src/valve/open.ts", "Regenerate the valve table."),
	fact(6, "When ENOENT names fixtures/seed.json", "Run the seed script."),
	fact(
		7,
		"When TS2345 appears in src/ledger/post.ts",
		"Use the ledger amount type.",
	),
	fact(
		8,
		"When the test refuses a stale etag fails",
		"Update the revision fixture.",
	),
	fact(9, "When SQLITE_LOCKED appears", "Clear the local index folder."),
	fact(10, "When a type error appears in a test", "Read the test twice."),
	fact(11, "When the build is slow", "Use the remote cache."),
	fact(12, "When ENOENT appears in a hook", "Install the hook again."),
	fact(13, "When a migration changes a table", "Write the down step."),
] as const;

/**
 * Tracked files of the fixture checkout. They hold the test names, the classes and the `ERR_*`
 * codes of {@link FAILURES} and of the tests of recall during work.
 */
export const FILES: Readonly<Record<string, string>> = {
	"src/valve/open.ts": "fail('ERR_VALVE_SHUT');\n",
	"src/ledger/post.ts":
		"class LedgerLockedError {}\nclass PaymentRefusedError {}\n",
	"src/other/file.ts": "fail('ERR_CASE_ONE', 'ERR_CASE_TWO');\n",
	"src/main.rs": "fn main() {}\n",
	"fixtures/seed.json": "{}\n",
	"remote_test.go":
		"func TestParsesRemote(t *testing.T) {}\nfunc TestParsesRemotes(t *testing.T) {}\n",
	"tests/test_quota.py": "def test_quota_resets():\n",
	"tests/test_other.py": "def test_other_thing():\n",
	"test/revisions.test.ts": 'it("refuses a stale etag", () => {});\n',
};

/** One failed command output, and the index of its fact or `null`. */
export interface Failure {
	/** Output text. */
	output: string;
	/** Index in {@link FACTS}, or `null` when no fact belongs to the failure. */
	fact: number | null;
}

/** The forty failures. */
export const FAILURES: readonly Failure[] = [
	{ output: "Exit code 1\nError: ERR_VALVE_SHUT", fact: 0 },
	{ output: "{ code: 'ERR_VALVE_SHUT', errno: -2 }", fact: 0 },
	{ output: "[build] step 3/9\n[ERR_VALVE_SHUT]: no reply", fact: 0 },
	{ output: "declined (PaymentRefusedError) for order 7", fact: 1 },
	{
		output: "PaymentRefusedError: card refused\n    at run (a.js:1:1)",
		fact: 1,
	},
	{ output: "LedgerLockedError: locked by 12", fact: 2 },
	{ output: "app.errors.LedgerLockedError: locked", fact: 2 },
	{ output: "Uncaught LedgerLockedError\n  at post", fact: 2 },
	{
		output: "--- FAIL: TestParsesRemote (0.01s)\nFAIL\nexit status 1",
		fact: 3,
	},
	{ output: "=== RUN TestParsesRemote\n--- FAIL: TestParsesRemote", fact: 3 },
	{
		output: "FAILED tests/test_quota.py::test_quota_resets - assert 1 == 2",
		fact: 4,
	},
	{ output: "FAILED tests/q.py::test_quota_resets[utc]", fact: 4 },
	{ output: "src/valve/open.ts:14:3 - error TS2339: no table", fact: 5 },
	{
		output: "src/valve/open.ts(2,9): error TS2339: x",
		fact: 5,
	},
	{
		output:
			"Error: ENOENT: no such file or directory, open 'fixtures/seed.json'",
		fact: 6,
	},
	{
		output: "src/ledger/post.ts(9,3): error TS2345: Argument of type string",
		fact: 7,
	},
	{ output: "(fail) revisions > refuses a stale etag [1.20ms]", fact: 8 },
	{ output: " × refuses a stale etag 12ms", fact: 8 },
	{ output: "\u001b[31merror SQLITE_LOCKED\u001b[0m: index is dirty", fact: 9 },
	{ output: "fatal SQLITE_LOCKED.", fact: 9 },
	{ output: "Exit code 1", fact: null },
	{ output: "", fact: null },
	{ output: "grep: no match", fact: null },
	{ output: "Error: ENOENT: no such file or directory, open 'x'", fact: null },
	{ output: "TypeError: Cannot read properties of undefined", fact: null },
	{ output: "src/other/file.ts(1,1): error TS2345: Argument", fact: null },
	{ output: "AssertionError: expected 1 to be 2", fact: null },
	{ output: "npm ERR! code ELIFECYCLE\nnpm ERR! errno 1", fact: null },
	{ output: "ERR_VALVE_SHUT_LATE: timeout", fact: null },
	{ output: "at load (node_modules/valve/src/valve/open.ts:3:1)", fact: null },
	{ output: "at load (/opt/other/src/valve/open.ts:3:1)", fact: null },
	{ output: "ERROR: the migration table is not there", fact: null },
	{ output: "error: the build is slow, the cache is remote", fact: null },
	{ output: "curl: (7) ECONNREFUSED 127.0.0.1:80", fact: null },
	{ output: "ValueError: invalid literal\nKeyError: 'ledger'", fact: null },
	{ output: "--- FAIL: TestParsesRemotes (0.01s)", fact: null },
	{ output: "FAILED tests/test_other.py::test_other_thing", fact: null },
	{ output: "bash: valve: command not found", fact: null },
	{ output: "src/valve/open.ts:14:3 - error: no table", fact: null },
	{ output: "thread 'main' panicked at src/main.rs:3:5: boom", fact: null },
];
