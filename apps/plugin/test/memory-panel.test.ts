import type {
	MemoryOwnerAction,
	MemoryOwnerState,
	MemoryRecordSelection,
} from "@vaultwire/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ConfirmRequest,
	MemoryPanel,
	type MemoryPanelHost,
} from "../src/memory/memory-panel";
import type { OwnerMemoryApi, OwnerResult } from "../src/memory/owner-client";
import type { OwnerSessionStatus } from "../src/memory/owner-session";
import {
	deletionPreviewFixture,
	deletionReceiptFixture,
	MEMORY_IDS,
	ownerStateFixture,
	PROJECT_A,
	PROJECT_B,
	promotionPreviewFixture,
} from "./fixtures/owner-memory";

/** Count of HTML string writes to any fake element. The panel must never make one. */
let htmlWrites = 0;

/** Minimal element model with the DOM members that the memory panel uses. */
class FakeElement {
	textContent = "";
	value = "";
	checked = false;
	disabled = false;
	type = "";
	readonly children: FakeElement[] = [];
	private readonly attributes = new Map<string, string>();
	private readonly listeners = new Map<string, Array<() => void>>();

	/** Creates one synthetic element with the given tag name. */
	constructor(readonly tagName: string) {}

	/** Records an HTML write. The panel must set text only. */
	set innerHTML(_value: string) {
		htmlWrites += 1;
	}

	/** Records an HTML write. The panel must set text only. */
	set outerHTML(_value: string) {
		htmlWrites += 1;
	}

	/** Records an HTML write. The panel must set text only. */
	insertAdjacentHTML(_position: string, _value: string): void {
		htmlWrites += 1;
	}

	/** Adds child elements in their rendered order. */
	append(...elements: FakeElement[]): void {
		this.children.push(...elements);
	}

	/** Replaces every child, as the panel does on each render. */
	replaceChildren(...elements: FakeElement[]): void {
		this.children.splice(0, this.children.length, ...elements);
	}

	/** Stores one attribute for later lookup. */
	setAttribute(name: string, value: string): void {
		this.attributes.set(name, value);
	}

	/** Reads one stored attribute. */
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	/** Captures one event listener. */
	addEventListener(name: string, listener: () => void): void {
		this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
	}

	/** Runs every captured listener of one event. */
	dispatch(name: string): void {
		for (const listener of this.listeners.get(name) ?? []) listener();
	}

	/** Runs the click listeners. */
	click(): void {
		this.dispatch("click");
	}

	/** Returns the text of this element and all its descendants. */
	text(): string {
		return [this.textContent, ...this.children.map((child) => child.text())]
			.filter(Boolean)
			.join(" ");
	}

	/** Returns this element and every descendant, depth first. */
	all(): FakeElement[] {
		return [this, ...this.children.flatMap((child) => child.all())];
	}
}

/** Finds the one element with the given panel action attribute. */
function control(root: FakeElement, action: string): FakeElement {
	const found = root
		.all()
		.filter((element) => element.getAttribute("data-action") === action);
	if (found.length !== 1)
		throw new Error(`expected one control ${action}, found ${found.length}`);
	return found[0] as FakeElement;
}

/** Reports whether one panel action control exists. */
function hasControl(root: FakeElement, action: string): boolean {
	return root
		.all()
		.some((element) => element.getAttribute("data-action") === action);
}

/** Waits one macrotask, so every queued promise of the panel completes. */
async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Fake owner API that returns queued results and records each call. */
class FakeApi implements OwnerMemoryApi {
	readonly actions: MemoryOwnerAction[] = [];
	readonly calls: string[] = [];
	states: Array<
		OwnerResult<MemoryOwnerState> | Promise<OwnerResult<MemoryOwnerState>>
	> = [];
	actResults: Array<
		| OwnerResult<{ owner_revision: number }>
		| Promise<OwnerResult<{ owner_revision: number }>>
	> = [];
	deletionPreviews: Array<
		| Awaited<ReturnType<OwnerMemoryApi["previewDeletion"]>>
		| ReturnType<OwnerMemoryApi["previewDeletion"]>
	> = [];
	deletionConfirms: Array<
		Awaited<ReturnType<OwnerMemoryApi["confirmDeletion"]>>
	> = [];
	promotionPreviews: Array<
		Awaited<ReturnType<OwnerMemoryApi["previewPromotion"]>>
	> = [];
	promotionConfirms: Array<
		Awaited<ReturnType<OwnerMemoryApi["confirmPromotion"]>>
	> = [];
	readonly bodies: unknown[] = [];

	/** Returns the next queued state, or the fixture state. */
	async readState() {
		this.calls.push("readState");
		return (
			this.states.shift() ?? { ok: true as const, value: ownerStateFixture }
		);
	}
	/** Records the action and returns the next queued result. */
	async act(action: MemoryOwnerAction) {
		this.calls.push("act");
		this.actions.push(action);
		return (
			this.actResults.shift() ?? {
				ok: true as const,
				value: { owner_revision: action.expected_owner_revision + 1 },
			}
		);
	}
	/** Records the preview request and returns the next queued preview. */
	async previewDeletion(request: { selection: MemoryRecordSelection }) {
		this.calls.push("previewDeletion");
		this.bodies.push(request);
		return (
			this.deletionPreviews.shift() ?? {
				ok: true as const,
				value: deletionPreviewFixture,
			}
		);
	}
	/** Records the deletion request and returns the next queued receipt. */
	async confirmDeletion(
		request: Parameters<OwnerMemoryApi["confirmDeletion"]>[0],
	) {
		this.calls.push("confirmDeletion");
		this.bodies.push(request);
		return (
			this.deletionConfirms.shift() ?? {
				ok: true as const,
				value: deletionReceiptFixture,
			}
		);
	}
	/** Records the promotion preview request and returns the next queued preview. */
	async previewPromotion(
		request: Parameters<OwnerMemoryApi["previewPromotion"]>[0],
	) {
		this.calls.push("previewPromotion");
		this.bodies.push(request);
		return (
			this.promotionPreviews.shift() ?? {
				ok: true as const,
				value: promotionPreviewFixture,
			}
		);
	}
	/** Records the promotion request and returns the next queued result. */
	async confirmPromotion(
		request: Parameters<OwnerMemoryApi["confirmPromotion"]>[0],
	) {
		this.calls.push("confirmPromotion");
		this.bodies.push(request);
		return (
			this.promotionConfirms.shift() ?? {
				ok: true as const,
				value: {
					promoted: [
						{
							source_memory_id: MEMORY_IDS[0],
							general_memory_id: "0190a000-0000-7000-8000-000000000100",
						},
					],
				},
			}
		);
	}
}

/** Builds a mounted panel with a fake session, a fake API and a recorded confirm. */
async function setup(
	status: OwnerSessionStatus = "approved",
	initial: MemoryOwnerState = ownerStateFixture,
) {
	const api = new FakeApi();
	api.states.push({ ok: true, value: initial });
	const confirms: ConfirmRequest[] = [];
	let answer = true;
	const session = {
		current: status,
		status: () => session.current,
		approve: vi.fn(async () => "https://service.test/authorize"),
	};
	const host: MemoryPanelHost & {
		confirm: MemoryPanelHost["confirm"];
	} = {
		session,
		api,
		confirm: async (request) => {
			confirms.push(request);
			return answer;
		},
	};
	const panel = new MemoryPanel(host);
	const root = new FakeElement("div");
	panel.mount(root as unknown as HTMLElement);
	await panel.load();
	return {
		panel,
		api,
		root,
		session,
		host,
		confirms,
		answer: (value: boolean) => {
			answer = value;
		},
	};
}

beforeEach(() => {
	htmlWrites = 0;
	vi.stubGlobal("document", {
		createElement: (tag: string) => new FakeElement(tag),
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("memory panel", () => {
	it("offers owner approval when no owner token is live", async () => {
		const test = await setup("signed_out");
		expect(test.api.calls).toEqual([]);
		control(test.root, "approve").click();
		await settle();
		expect(test.session.approve).toHaveBeenCalledOnce();
		expect(test.root.text()).toContain("Finish the approval in the browser");
	});

	it("renders projects, aliases, grants and the budget from the owner state", async () => {
		const test = await setup();
		const text = test.root.text();
		expect(text).toContain("projects/alpha");
		expect(text).toContain("github.com/example/alpha (active)");
		expect(text).toContain("github.com/example/alpha-old (withdrawn)");
		expect(text).toContain("projects/beta");
		expect(text).toContain("suspended");
		expect(text).toContain("Laptop recall");
		expect(text).toContain("<b>Adapter</b>");
		expect(control(test.root, "budget-daily").value).toBe("10");
		expect(control(test.root, "budget-monthly").value).toBe("200");
		expect(control(test.root, "capture:grant-2").checked).toBe(false);
		expect(control(test.root, "recall:grant-2").checked).toBe(true);
	});

	it("offers project deletion only for a project without live grants", async () => {
		const test = await setup();
		expect(hasControl(test.root, `delete-project:${PROJECT_A}`)).toBe(false);
		expect(hasControl(test.root, `delete-project:${PROJECT_B}`)).toBe(true);
	});

	it("sends a switch change at the observed revision and reloads", async () => {
		const test = await setup();
		const capture = control(test.root, "capture:grant-2");
		capture.checked = true;
		capture.dispatch("change");
		await settle();
		expect(test.api.actions).toEqual([
			{
				action: "set_grant_controls",
				grant_id: "grant-2",
				capture_enabled: true,
				recall_enabled: true,
				expected_owner_revision: 7,
			},
		]);
		expect(test.api.calls).toEqual(["readState", "act", "readState"]);
	});

	it("reloads once on a stale revision and does not retry the action", async () => {
		const test = await setup();
		test.api.actResults.push({
			ok: false,
			error: { kind: "stale_revision", owner_revision: 9 },
		});
		test.api.states.push({
			ok: true,
			value: { ...ownerStateFixture, owner_revision: 9 },
		});
		control(test.root, `project-state:${PROJECT_A}`).click();
		await settle();
		expect(test.api.calls).toEqual(["readState", "act", "readState"]);
		expect(test.api.actions).toHaveLength(1);
		expect(test.root.text()).toContain(
			"The memory state changed. Review it and try again.",
		);

		control(test.root, `project-state:${PROJECT_A}`).click();
		await settle();
		expect(test.api.actions[1]?.expected_owner_revision).toBe(9);
	});

	it("names the whole-client effect before it revokes a client", async () => {
		const test = await setup();
		test.answer(false);
		control(test.root, "revoke:grant-1").click();
		await settle();
		expect(test.confirms[0]?.message).toContain("Laptop recall");
		expect(test.confirms[0]?.message).toContain(
			"Every grant of this client stops, its vault grants included.",
		);
		expect(test.api.actions).toEqual([]);

		test.answer(true);
		control(test.root, "revoke:grant-1").click();
		await settle();
		expect(test.api.actions).toEqual([
			{
				action: "revoke_client",
				grant_id: "grant-1",
				expected_owner_revision: 7,
			},
		]);
	});

	it("confirms alias withdrawal and project deletion with their targets", async () => {
		const test = await setup();
		control(test.root, "withdraw:github.com/example/alpha").click();
		await settle();
		control(test.root, `delete-project:${PROJECT_B}`).click();
		await settle();
		expect(test.confirms.map((request) => request.message)).toEqual([
			expect.stringContaining("github.com/example/alpha"),
			expect.stringContaining("projects/beta"),
		]);
		expect(test.api.actions.map((action) => action.action)).toEqual([
			"withdraw_alias",
			"delete_project",
		]);
		expect(
			test.api.actions.every((action) => action.expected_owner_revision === 7),
		).toBe(true);
	});

	it("checks the budget before it sends and confirms a zero budget", async () => {
		const test = await setup();
		control(test.root, "budget-daily").value = "300";
		control(test.root, "budget-save").click();
		await settle();
		expect(test.api.actions).toEqual([]);
		expect(test.root.text()).toContain(
			"The daily budget cannot exceed the monthly budget.",
		);

		control(test.root, "budget-daily").value = "0";
		control(test.root, "budget-monthly").value = "0";
		control(test.root, "budget-save").click();
		await settle();
		expect(test.confirms[0]?.message).toContain("Semantic work stops");
		expect(test.api.actions).toEqual([
			{
				action: "set_semantic_budget",
				budget: { daily_recalls: 0, monthly_recalls: 0 },
				expected_owner_revision: 7,
			},
		]);
	});

	it("asks for approval again when the owner token expires", async () => {
		const test = await setup();
		test.api.actResults.push({ ok: false, error: { kind: "unauthorized" } });
		test.session.current = "signed_out";
		control(test.root, `project-state:${PROJECT_A}`).click();
		await settle();
		expect(test.root.text()).toContain("Owner access expired. Approve again.");
		expect(hasControl(test.root, "approve")).toBe(true);
	});

	it("previews, confirms and shows the receipt of a record deletion", async () => {
		const test = await setup();
		control(test.root, "deletion-by").value = "kind";
		control(test.root, "deletion-project").value = PROJECT_A;
		control(test.root, "deletion-kind").value = "decision";
		control(test.root, "deletion-preview").click();
		await settle();
		expect(test.api.bodies[0]).toEqual({
			selection: { by: "kind", project_id: PROJECT_A, kind: "decision" },
		});
		const previewText = test.root.text();
		expect(previewText).toContain("2 notes");
		expect(previewText).toContain("6 revisions");
		expect(previewText).toContain("2 vectors");

		control(test.root, "deletion-confirm").click();
		await settle();
		expect(test.confirms.at(-1)?.message).toContain(
			"Delete 2 records: the decision records of projects/alpha.",
		);
		expect(test.api.bodies[1]).toEqual({
			preview_hash: deletionPreviewFixture.preview_hash,
			epoch: deletionPreviewFixture.epoch,
			items: [
				{ memory_id: MEMORY_IDS[0], ledger_rev: 3 },
				{ memory_id: MEMORY_IDS[1], ledger_rev: 5 },
			],
		});
		const receipt = test.root.text();
		expect(receipt).toContain("notes: verified (2)");
		expect(receipt).toContain("vectors: pending (2)");
		expect(receipt).toContain("revisions: retained until 2027-01-12 (6)");
		expect(receipt).toContain("device_copies: unverified (1)");
	});

	it("parses an item selection of memory IDs and ledger revisions", async () => {
		const test = await setup();
		control(test.root, "deletion-by").value = "items";
		control(test.root, "deletion-project").value = PROJECT_A;
		control(test.root, "deletion-items").value =
			`${MEMORY_IDS[0]} 3\n\n${MEMORY_IDS[1]} 5\n`;
		control(test.root, "deletion-preview").click();
		await settle();
		expect(test.api.bodies[0]).toEqual({
			selection: {
				by: "items",
				project_id: PROJECT_A,
				items: [
					{ memory_id: MEMORY_IDS[0], ledger_rev: 3 },
					{ memory_id: MEMORY_IDS[1], ledger_rev: 5 },
				],
			},
		});

		control(test.root, "deletion-items").value = "not-an-id x";
		control(test.root, "deletion-preview").click();
		await settle();
		expect(
			test.api.calls.filter((call) => call === "previewDeletion"),
		).toHaveLength(1);
		expect(test.root.text()).toContain(
			"Write one memory ID and ledger revision",
		);
	});

	it("reports record deletion that the server does not implement yet", async () => {
		const test = await setup();
		test.api.deletionPreviews.push({
			ok: false,
			error: { kind: "not_implemented" },
		});
		control(test.root, "deletion-project").value = PROJECT_A;
		control(test.root, "deletion-preview").click();
		await settle();
		expect(test.root.text()).toContain(
			"Record deletion is not available on this server yet.",
		);
		expect(hasControl(test.root, "deletion-confirm")).toBe(false);
		expect(test.api.actions).toEqual([]);
		expect(test.api.calls).toEqual(["readState", "previewDeletion"]);
		expect(test.confirms).toEqual([]);
		expect(test.root.text()).toContain("projects/alpha");
		expect(control(test.root, "budget-daily").value).toBe("10");
	});

	it("shows the proposed general text and confirms the promotion as previewed", async () => {
		const test = await setup();
		control(test.root, "promotion-project").value = PROJECT_A;
		control(test.root, "promotion-items").value = `${MEMORY_IDS[0]} 3`;
		control(test.root, "promotion-preview").click();
		await settle();
		expect(test.api.bodies[0]).toEqual({
			project_id: PROJECT_A,
			items: [{ memory_id: MEMORY_IDS[0], ledger_rev: 3 }],
		});
		expect(test.root.text()).toContain("Use a disposable test vault");

		control(test.root, "promotion-confirm").click();
		await settle();
		expect(test.api.bodies[1]).toEqual({
			preview_hash: promotionPreviewFixture.preview_hash,
			epoch: promotionPreviewFixture.epoch,
			items: promotionPreviewFixture.items,
		});
		expect(test.root.text()).toContain("Promoted 1 record to general memory.");
	});

	it("drops the owner state when it unmounts", async () => {
		const test = await setup();
		test.panel.unmount();
		expect(test.root.children).toEqual([]);
	});

	it("names the selection target in the deletion confirmation", async () => {
		const test = await setup();
		control(test.root, "deletion-project").value = PROJECT_A;
		control(test.root, "deletion-preview").click();
		await settle();
		control(test.root, "deletion-confirm").click();
		await settle();
		expect(test.confirms.at(-1)?.message).toContain(
			"Delete 2 records: all records of projects/alpha.",
		);

		control(test.root, "deletion-by").value = "items";
		control(test.root, "deletion-items").value =
			`${MEMORY_IDS[0]} 3\n${MEMORY_IDS[1]} 5`;
		control(test.root, "deletion-preview").click();
		await settle();
		control(test.root, "deletion-confirm").click();
		await settle();
		expect(test.confirms.at(-1)?.message).toContain(
			"Delete 2 records: 2 selected records of projects/alpha.",
		);
	});

	it("shows no delete button for a preview without records", async () => {
		const test = await setup();
		test.api.deletionPreviews.push({
			ok: true,
			value: { ...deletionPreviewFixture, items: [] },
		});
		control(test.root, "deletion-preview").click();
		await settle();
		expect(hasControl(test.root, "deletion-confirm")).toBe(false);
		expect(test.root.text()).toContain("No records match this selection.");
	});

	it("runs one record call at a time", async () => {
		const test = await setup();
		/** Resolves the held response, so the queued call completes. */
		let release: () => void = () => undefined;
		test.api.deletionPreviews.push(
			new Promise((resolve) => {
				release = () => resolve({ ok: true, value: deletionPreviewFixture });
			}),
		);
		control(test.root, "deletion-preview").click();
		control(test.root, "deletion-preview").click();
		control(test.root, "promotion-items").value = `${MEMORY_IDS[0]} 3`;
		control(test.root, "promotion-preview").click();
		await settle();
		release();
		await settle();
		expect(test.api.calls.filter((call) => call !== "readState")).toEqual([
			"previewDeletion",
		]);
	});

	it("puts a switch back when the panel is busy with another action", async () => {
		const test = await setup();
		/** Resolves the held response, so the queued call completes. */
		let release: () => void = () => undefined;
		test.api.actResults.push(
			new Promise((resolve) => {
				release = () => resolve({ ok: true, value: { owner_revision: 8 } });
			}),
		);
		const first = control(test.root, "capture:grant-1");
		first.checked = false;
		first.dispatch("change");
		const second = control(test.root, "capture:grant-2");
		second.checked = true;
		second.dispatch("change");
		await settle();
		expect(second.checked).toBe(false);
		expect(test.api.actions).toHaveLength(1);
		release();
		await settle();
	});

	it("keeps the newest state when an older read answers late", async () => {
		const test = await setup();
		/** Resolves the older state read after the newer one. */
		let releaseOld: () => void = () => undefined;
		test.api.states.push(
			new Promise((resolve) => {
				releaseOld = () =>
					resolve({
						ok: true,
						value: { ...ownerStateFixture, owner_revision: 1 },
					});
			}),
			{ ok: true, value: { ...ownerStateFixture, owner_revision: 9 } },
		);
		const older = test.panel.load();
		await test.panel.load();
		releaseOld();
		await older;
		control(test.root, `project-state:${PROJECT_A}`).click();
		await settle();
		expect(test.api.actions[0]?.expected_owner_revision).toBe(9);
	});

	it("asks for approval again when the owner token expires without a request", async () => {
		const test = await setup();
		test.session.current = "signed_out";
		await test.panel.load();
		expect(test.root.text()).toContain("Owner access expired. Approve again.");
		expect(hasControl(test.root, "approve")).toBe(true);
		expect(hasControl(test.root, "budget-save")).toBe(false);
	});

	it("names the client ID when the client name is empty", async () => {
		const grant = ownerStateFixture.grants[0];
		if (!grant) throw new Error("fixture grant missing");
		const test = await setup("approved", {
			...ownerStateFixture,
			grants: [{ ...grant, client_name: "" }],
		});
		test.answer(false);
		control(test.root, "revoke:grant-1").click();
		await settle();
		expect(test.confirms[0]?.message).toContain("Revoke the client client-1.");
	});

	it("renders server text as text and never writes HTML", async () => {
		const markup = "<img src=x onerror=alert(1)>";
		const project = ownerStateFixture.projects[0];
		const grant = ownerStateFixture.grants[0];
		if (!project || !grant) throw new Error("fixture missing");
		const test = await setup("approved", {
			...ownerStateFixture,
			projects: [
				{
					...project,
					display_path: markup,
					aliases: [{ ...project.aliases[0], display: markup } as never],
				},
			],
			grants: [{ ...grant, client_name: markup }],
		});
		test.api.promotionPreviews.push({
			ok: true,
			value: {
				...promotionPreviewFixture,
				items: [
					{
						source: { memory_id: MEMORY_IDS[0], ledger_rev: 3 },
						condition: markup,
						conclusion: markup,
					},
				],
			},
		});
		control(test.root, "deletion-preview").click();
		await settle();
		control(test.root, "deletion-confirm").click();
		await settle();
		control(test.root, "promotion-items").value = `${MEMORY_IDS[0]} 3`;
		control(test.root, "promotion-preview").click();
		await settle();
		const text = test.root.text();
		expect(text).toContain(`${markup} (active`);
		expect(text).toContain(`Conclusion: ${markup}`);
		expect(text).toContain("notes: verified (2)");
		expect(htmlWrites).toBe(0);
	});

	it("reports a state change during the confirmation instead of a silent stop", async () => {
		const test = await setup();
		test.api.states.push({
			ok: true,
			value: { ...ownerStateFixture, owner_revision: 9 },
		});
		test.host.confirm = async () => {
			await test.panel.load();
			return true;
		};
		control(test.root, "revoke:grant-1").click();
		await settle();
		expect(test.api.actions).toEqual([]);
		expect(test.root.text()).toContain(
			"The memory state changed. Review it and try again.",
		);
	});

	it("says that the server changed after a server URL change", async () => {
		const test = await setup();
		test.session.current = "signed_out";
		test.panel.serverChanged();
		const text = test.root.text();
		expect(text).toContain(
			"The server URL changed. Approve owner access for the new server.",
		);
		expect(text).not.toContain("Owner access expired");
		expect(hasControl(test.root, "approve")).toBe(true);
	});
});
