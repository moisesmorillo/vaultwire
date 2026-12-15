import {
	MEMORY_ISSUES_OPEN_MAX,
	MEMORY_OWNER_ISSUE_LIST_MAX,
	MEMORY_OWNER_TOKEN_TTL_SECONDS,
	MEMORY_RECORD_SELECTION_MAX,
	MemoryDeletionPreviewSchema,
	MemoryDeletionReceiptSchema,
	MemoryDeletionRequestSchema,
	MemoryIssueKindSchema,
	MemoryOwnerActionSchema,
	MemoryOwnerAuthorizationContextSchema,
	MemoryOwnerErrorSchema,
	MemoryOwnerIssuesSchema,
	MemoryOwnerStateSchema,
	MemoryPromotionRequestSchema,
	MemoryRecordSelectionSchema,
	MemorySemanticBudgetSchema,
	OwnerScopeSchema,
} from "@protocol/schemas/memory-owner";
import { describe, expect, it } from "vitest";

/** Synthetic opaque project ID. */
const PROJECT = "a".repeat(32);
/** Synthetic UUIDv7 memory ID. */
const MEMORY_ID = "0190a5d2-7c4e-7a3b-8f00-0123456789ab";

describe("owner memory contracts", () => {
	it("has one owner scope and a short token life", () => {
		expect(OwnerScopeSchema.options).toEqual(["owner:memory"]);
		expect(MEMORY_OWNER_TOKEN_TTL_SECONDS).toBe(900);
		expect(
			MemoryOwnerAuthorizationContextSchema.safeParse({
				client_id: "c",
				grant_id: "g",
				scopes: ["owner:memory"],
			}).success,
		).toBe(true);
		for (const scopes of [["vault:read"], ["memory:recall"], []])
			expect(
				MemoryOwnerAuthorizationContextSchema.safeParse({
					client_id: "c",
					grant_id: "g",
					scopes,
				}).success,
			).toBe(false);
	});

	it("keeps the semantic budget zero by default and daily within monthly", () => {
		expect(MemorySemanticBudgetSchema.parse({})).toEqual({
			daily_recalls: 0,
			monthly_recalls: 0,
		});
		expect(
			MemorySemanticBudgetSchema.safeParse({
				daily_recalls: 1_000,
				monthly_recalls: 25_000,
			}).success,
		).toBe(true);
		for (const budget of [
			{ daily_recalls: 2, monthly_recalls: 1 },
			{ daily_recalls: -1, monthly_recalls: 0 },
			{ daily_recalls: 0, monthly_recalls: 1_000_001 },
			{ daily_recalls: 0.5, monthly_recalls: 1 },
		])
			expect(MemorySemanticBudgetSchema.safeParse(budget).success).toBe(false);
	});

	it("needs the observed owner revision on every action", () => {
		const actions = [
			{ action: "withdraw_alias", remote_key: "github.com/o/r" },
			{ action: "set_project_state", project_id: PROJECT, state: "suspended" },
			{ action: "delete_project", project_id: PROJECT },
			{ action: "revoke_client", grant_id: "grant-1" },
			{
				action: "set_grant_controls",
				grant_id: "grant-1",
				capture_enabled: false,
				recall_enabled: true,
			},
			{
				action: "set_semantic_budget",
				budget: { daily_recalls: 1, monthly_recalls: 2 },
			},
			{
				action: "resolve_conflict",
				conflict_id: "01890000-0000-7000-8000-000000000001",
			},
		];
		for (const action of actions) {
			expect(
				MemoryOwnerActionSchema.safeParse({
					...action,
					expected_owner_revision: 3,
				}).success,
			).toBe(true);
			expect(MemoryOwnerActionSchema.safeParse(action).success).toBe(false);
		}
		expect(
			MemoryOwnerActionSchema.safeParse({
				action: "delete_project",
				project_id: PROJECT,
				expected_owner_revision: 3,
				extra: true,
			}).success,
		).toBe(false);
	});

	it("reads the owner state with grants, controls and the budget", () => {
		const state = MemoryOwnerStateSchema.parse({
			owner_revision: 0,
			projects: [
				{
					project_id: PROJECT,
					display_path: "github.com/o/r",
					state: "active",
					aliases: [
						{
							remote_key: "github.com/o/r",
							display: "github.com/o/r",
							state: "active",
						},
					],
					grants: 1,
				},
			],
			grants: [
				{
					grant_id: "grant-1",
					client_id: "client-1",
					client_name: "Claude Code · macOS",
					role: "adapter",
					project_id: PROJECT,
					created_at: 1,
					last_used_at: null,
					capture_enabled: true,
					recall_enabled: true,
				},
			],
			budget: { daily_recalls: 0, monthly_recalls: 0 },
		});
		expect(state.grants[0]?.capture_enabled).toBe(true);
	});

	it("returns the current revision with a stale-revision refusal", () => {
		expect(
			MemoryOwnerErrorSchema.safeParse({
				error: "stale_revision",
				message: "Reload.",
				owner_revision: 4,
			}).success,
		).toBe(true);
		expect(
			MemoryOwnerErrorSchema.safeParse({
				error: "stale_revision",
				message: "Reload.",
			}).success,
		).toBe(false);
	});
});

describe("selective deletion and promotion contracts", () => {
	const item = { memory_id: MEMORY_ID, ledger_rev: 2 };

	it("selects by project, by kind, or item by item at observed ledger revisions", () => {
		for (const selection of [
			{ by: "project", project_id: PROJECT },
			{ by: "kind", project_id: PROJECT, kind: "incident" },
			{ by: "items", project_id: PROJECT, items: [item] },
		])
			expect(MemoryRecordSelectionSchema.safeParse(selection).success).toBe(
				true,
			);
		expect(
			MemoryRecordSelectionSchema.safeParse({
				by: "items",
				project_id: PROJECT,
				items: [],
			}).success,
		).toBe(false);
		expect(
			MemoryRecordSelectionSchema.safeParse({
				by: "items",
				project_id: PROJECT,
				items: Array.from({ length: MEMORY_RECORD_SELECTION_MAX + 1 }, () => ({
					...item,
				})),
			}).success,
		).toBe(false);
	});

	it("binds a deletion to its preview hash and every observed revision", () => {
		const preview = MemoryDeletionPreviewSchema.parse({
			preview_hash: "f".repeat(64),
			epoch: "e".repeat(32),
			items: [{ ...item, scope: PROJECT, kind: "incident" }],
			counts: {
				notes: 1,
				revisions: 3,
				vectors: 1,
				receipts: 2,
				conflicts: 0,
				archive: 0,
			},
		});
		expect(
			MemoryDeletionRequestSchema.safeParse({
				preview_hash: preview.preview_hash,
				epoch: preview.epoch,
				items: [item],
			}).success,
		).toBe(true);
		expect(
			MemoryDeletionRequestSchema.safeParse({
				preview_hash: "f".repeat(64),
				epoch: "e".repeat(32),
				items: [{ memory_id: MEMORY_ID }],
			}).success,
		).toBe(false);
	});

	it("reports erasure per destination and never verifies device copies", () => {
		const receipt = {
			receipt_id: MEMORY_ID,
			preview_hash: "f".repeat(64),
			completed_at: 10,
			destinations: [
				{ destination: "notes", state: "verified", count: 1 },
				{ destination: "vectors", state: "pending", count: 1 },
				{
					destination: "revisions",
					state: "retained_until",
					count: 3,
					retained_until: "2027-01-12",
				},
				{ destination: "device_copies", state: "unverified", count: 1 },
			],
		};
		expect(MemoryDeletionReceiptSchema.safeParse(receipt).success).toBe(true);
		expect(
			MemoryDeletionReceiptSchema.safeParse({
				...receipt,
				destinations: [
					{ destination: "device_copies", state: "verified", count: 1 },
				],
			}).success,
		).toBe(false);
		expect(
			MemoryDeletionReceiptSchema.safeParse({
				...receipt,
				destinations: [
					{ destination: "revisions", state: "retained_until", count: 1 },
				],
			}).success,
		).toBe(false);
	});

	it("promotes chosen records to general with owner-reviewed text", () => {
		expect(
			MemoryPromotionRequestSchema.safeParse({
				preview_hash: "f".repeat(64),
				epoch: "e".repeat(32),
				items: [
					{
						source: item,
						condition: "When the build fails on X",
						conclusion: "Run Y first.",
					},
				],
			}).success,
		).toBe(true);
	});

	it("lists open memory issues and a null budget use", () => {
		expect(MEMORY_ISSUES_OPEN_MAX).toBe(512);
		expect(MEMORY_OWNER_ISSUE_LIST_MAX).toBe(513);
		expect(MemoryIssueKindSchema.options).toEqual([
			"oversized",
			"invalid",
			"mismatch",
			"misnamed",
			"duplicate",
			"unbound",
			"inactive",
			"index_debt",
			"projection_error",
			"configuration",
			"issue_overflow",
			"capacity",
		]);
		const issue = {
			kind: "capacity",
			scope: PROJECT,
			subject: `${PROJECT}:active_entries`,
			first_seen: 1,
		};
		const issues = { issues: [issue], budget_use: null };
		expect(MemoryOwnerIssuesSchema.parse(issues)).toEqual(issues);
		for (const scope of ["general", null])
			expect(
				MemoryOwnerIssuesSchema.safeParse({
					issues: [{ ...issue, scope }],
					budget_use: null,
				}).success,
			).toBe(true);
		const used = {
			issues: [],
			budget_use: { today_recalls: 3, month_recalls: 40, recovery_reserve: 5 },
		};
		expect(MemoryOwnerIssuesSchema.parse(used)).toEqual(used);
	});

	it("refuses issue lists outside the contract", () => {
		const issue = {
			kind: "inactive",
			scope: null,
			subject: "Agents/Memory/_pilot/general/x.md",
			first_seen: 1,
		};
		const bad: unknown[] = [
			{ issues: [{ ...issue, kind: "unknown" }], budget_use: null },
			{ issues: [{ ...issue, scope: "other" }], budget_use: null },
			{ issues: [{ ...issue, subject: "" }], budget_use: null },
			{ issues: [{ ...issue, count: 2 }], budget_use: null },
			{ issues: [{ ...issue, first_seen: -1 }], budget_use: null },
			{
				issues: Array.from(
					{ length: MEMORY_OWNER_ISSUE_LIST_MAX + 1 },
					() => issue,
				),
				budget_use: null,
			},
			{ issues: [] },
			{ issues: [], budget_use: null, extra: 1 },
			{
				issues: [],
				budget_use: {
					today_recalls: -1,
					month_recalls: 0,
					recovery_reserve: 0,
				},
			},
		];
		for (const value of bad)
			expect(MemoryOwnerIssuesSchema.safeParse(value).success).toBe(false);
	});
});
