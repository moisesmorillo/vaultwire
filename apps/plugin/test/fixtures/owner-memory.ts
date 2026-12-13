import {
	MemoryDeletionPreviewSchema,
	MemoryDeletionReceiptSchema,
	MemoryOwnerIssuesSchema,
	MemoryOwnerStateSchema,
	MemoryPromotionPreviewSchema,
} from "@vaultwire/protocol";

/** Synthetic project ID of the first fixture project. */
export const PROJECT_A = "0123456789abcdef0123456789abcdef";
/** Synthetic project ID of the second fixture project, which holds no live grant. */
export const PROJECT_B = "fedcba9876543210fedcba9876543210";
/** Synthetic epoch of the fixture vault. */
const EPOCH = "abcdef0123456789abcdef0123456789";
/** Synthetic SHA-256 hex value used as a preview hash. */
const HASH = "a".repeat(64);
/** Synthetic memory IDs (UUIDv7) of fixture records. */
export const MEMORY_IDS = [
	"0190a000-0000-7000-8000-000000000001",
	"0190a000-0000-7000-8000-000000000002",
] as const;

/**
 * Owner state with two projects and two grants, parsed by the protocol schema. The second grant
 * has a client name with markup, so a test can prove that the panel renders it as text.
 */
export const ownerStateFixture = MemoryOwnerStateSchema.parse({
	owner_revision: 7,
	projects: [
		{
			project_id: PROJECT_A,
			display_path: "projects/alpha",
			state: "active",
			grants: 2,
			aliases: [
				{
					remote_key: "github.com/example/alpha",
					display: "github.com/example/alpha",
					state: "active",
				},
				{
					remote_key: "github.com/example/alpha-old",
					display: "github.com/example/alpha-old",
					state: "withdrawn",
				},
			],
		},
		{
			project_id: PROJECT_B,
			display_path: "projects/beta",
			state: "suspended",
			grants: 0,
			aliases: [],
		},
	],
	grants: [
		{
			grant_id: "grant-1",
			client_id: "client-1",
			client_name: "Laptop recall",
			role: "recall",
			project_id: PROJECT_A,
			created_at: 1_700_000_000_000,
			last_used_at: 1_700_000_100_000,
			capture_enabled: true,
			recall_enabled: true,
		},
		{
			grant_id: "grant-2",
			client_id: "client-2",
			client_name: "<b>Adapter</b>",
			role: "adapter",
			project_id: PROJECT_A,
			created_at: 1_700_000_000_000,
			last_used_at: null,
			capture_enabled: false,
			recall_enabled: true,
		},
	],
	budget: { daily_recalls: 10, monthly_recalls: 200 },
});

/** Deletion preview of the two fixture records of project A, parsed by the protocol schema. */
export const deletionPreviewFixture = MemoryDeletionPreviewSchema.parse({
	preview_hash: HASH,
	epoch: EPOCH,
	items: [
		{
			memory_id: MEMORY_IDS[0],
			ledger_rev: 3,
			scope: PROJECT_A,
			kind: "decision",
		},
		{
			memory_id: MEMORY_IDS[1],
			ledger_rev: 5,
			scope: PROJECT_A,
			kind: "procedure",
		},
	],
	counts: {
		notes: 2,
		revisions: 6,
		vectors: 2,
		receipts: 1,
		conflicts: 0,
		archive: 1,
	},
});

/** Deletion receipt with each erasure state, parsed by the protocol schema. */
export const deletionReceiptFixture = MemoryDeletionReceiptSchema.parse({
	receipt_id: "0190a000-0000-7000-8000-0000000000ff",
	preview_hash: HASH,
	completed_at: 1_700_000_200_000,
	destinations: [
		{ destination: "notes", state: "verified", count: 2 },
		{ destination: "vectors", state: "pending", count: 2 },
		{
			destination: "revisions",
			state: "retained_until",
			count: 6,
			retained_until: "2027-01-12",
		},
		{ destination: "device_copies", state: "unverified", count: 1 },
	],
});

/** Promotion preview of the first fixture record, parsed by the protocol schema. */
export const promotionPreviewFixture = MemoryPromotionPreviewSchema.parse({
	preview_hash: "b".repeat(64),
	epoch: EPOCH,
	items: [
		{
			source: { memory_id: MEMORY_IDS[0], ledger_rev: 3 },
			condition: "When a sync test needs a vault",
			conclusion: "Use a disposable test vault",
		},
	],
});

/** Issue list with no open issue and no counted semantic use. */
export const noIssuesFixture = MemoryOwnerIssuesSchema.parse({
	issues: [],
	budget_use: null,
});

/**
 * Issue list with one issue of each capacity limit of {@link PROJECT_A} and one issue of each
 * other kind, parsed by the protocol schema. `budget_use` is `null`.
 */
export const ownerIssuesFixture = MemoryOwnerIssuesSchema.parse({
	issues: [
		...[
			"database",
			"vault_files",
			"pilot_files",
			"active_entries",
			"archive",
			"conflicts",
			"reconcile",
			"future_limit",
		].map((limit, index) => ({
			kind: "capacity",
			scope: PROJECT_A,
			subject: `${PROJECT_A}:${limit}`,
			first_seen: 1_700_000_000_000 + index,
		})),
		...[
			["oversized", "Agents/Memory/_pilot/general/big.md"],
			["invalid", "Agents/Memory/_pilot/general/bad.md"],
			["mismatch", MEMORY_IDS[0]],
			["misnamed", "Agents/Memory/_pilot/general/name.md"],
			["duplicate", MEMORY_IDS[1]],
			["unbound", "Agents/Memory/_pilot/general/loose.md"],
			["inactive", "Agents/Memory/_pilot/general/old.md"],
			["index_debt", MEMORY_IDS[0]],
			["projection_error", "Agents/Memory/_pilot/general/fail.md"],
			["configuration", "SERVICE_ORIGIN"],
			["issue_overflow", "memory_issues"],
		].map(([kind, subject]) => ({
			kind,
			scope: null,
			subject,
			first_seen: 1_700_000_000_000,
		})),
	],
	budget_use: null,
});
