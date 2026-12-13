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
	noIssuesFixture,
	ownerIssuesFixture,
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
	/** Queued issue list results. An empty queue returns {@link noIssuesFixture}. */
	issues: Array<Awaited<ReturnType<OwnerMemoryApi["readIssues"]>>> = [];
	/** Number of issue list reads. They stay out of `calls`. */
	issueReads = 0;

	/** Returns the next queued issue list, or a list without issues. */
	async readIssues() {
		this.issueReads += 1;
		return this.issues.shift() ?? { ok: true as const, value: noIssuesFixture };
	}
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

/** Builds a mounted, approved panel around a prepared fake API. */
async function setupWith(api: FakeApi) {
	return setup("approved", ownerStateFixture, api);
}

/** Builds a mounted panel with a fake session, a fake API and a recorded confirm. */
async function setup(
	status: OwnerSessionStatus = "approved",
	initial: MemoryOwnerState = ownerStateFixture,
	api: FakeApi = new FakeApi(),
) {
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

describe("memory panel issues", () => {
	it("says that no issue is open and that semantic use is not counted yet", async () => {
		const test = await setup();
		const text = test.root.text();
		expect(test.api.issueReads).toBe(1);
		expect(text).toContain("Issues");
		expect(text).toContain("No open memory issues.");
		expect(text).toContain("Semantic use: not counted yet.");
	});

	it("gives one plain sentence for each capacity limit and each other kind", async () => {
		const api = new FakeApi();
		api.issues.push({ ok: true, value: ownerIssuesFixture });
		const test = await setupWith(api);
		const text = test.root.text();
		for (const sentence of [
			"Capture stopped for projects/alpha: the vault database is full.",
			"Capture stopped for projects/alpha: the vault is at its file limit.",
			"Capture stopped for projects/alpha: the memory folder is at its file limit.",
			"Capture stopped for projects/alpha: the project is at its active entry limit.",
			"Replacements stopped for projects/alpha: the project archive is full.",
			"Replacements stopped for projects/alpha: the project has too many open conflicts. Resolve a conflict first. It clears after the next replacement passes.",
			"Capture stopped for projects/alpha: the database has no room for a repair pass.",
			"Capture stopped for projects/alpha at the limit future_limit.",
			"A memory note is too large to read: Agents/Memory/_pilot/general/big.md.",
			"A memory note does not parse: Agents/Memory/_pilot/general/bad.md.",
			"A memory note has authority fields that differ from the ledger",
			"A memory note has a file name that does not match its memory ID: Agents/Memory/_pilot/general/name.md.",
			"A memory note repeats another current fact",
			"A file in a memory folder is not bound to a memory record: Agents/Memory/_pilot/general/loose.md.",
			"A file is at the path of a retired, superseded or withdrawn memory record: Agents/Memory/_pilot/general/old.md.",
			"A memory record waits for semantic indexing",
			"Memory could not process a change to Agents/Memory/_pilot/general/fail.md.",
			"The server is not configured for semantic memory (SERVICE_ORIGIN).",
			"More issues are open than the server records. Fix the listed issues first.",
		])
			expect(text).toContain(sentence);
	});

	it("shows the counted semantic use", async () => {
		const api = new FakeApi();
		api.issues.push({
			ok: true,
			value: {
				issues: [],
				budget_use: {
					today_recalls: 4,
					month_recalls: 90,
					recovery_reserve: 10,
				},
			},
		});
		const test = await setupWith(api);
		expect(test.root.text()).toContain(
			"Semantic use: 4 recalls today, 90 this month, 10 held in reserve.",
		);
	});

	it("keeps the owner state when the issue list cannot be read", async () => {
		const api = new FakeApi();
		api.issues.push({ ok: false, error: { kind: "failed" } });
		const test = await setupWith(api);
		const text = test.root.text();
		expect(text).toContain("projects/alpha");
		expect(text).toContain("The memory issues could not be read.");
		expect(text).not.toContain("No open memory issues.");
	});

	it("ignores a reload while an action waits for its confirmation", async () => {
		const test = await setup();
		/** Settles the pending confirmation with the owner answer. */
		let decide: (answer: boolean) => void = () => {};
		test.host.confirm = () =>
			new Promise<boolean>((resolve) => {
				decide = resolve;
			});
		control(test.root, "revoke:grant-1").click();
		await settle();
		control(test.root, "issues-reload").click();
		await settle();
		expect(test.api.calls).toEqual(["readState"]);
		expect(test.api.issueReads).toBe(1);
		decide(false);
		await settle();
		expect(test.api.actions).toEqual([]);
	});

	it("asks for approval again when the issue read finds the owner token expired", async () => {
		const api = new FakeApi();
		api.issues.push({ ok: false, error: { kind: "unauthorized" } });
		const test = await setupWith(api);
		const text = test.root.text();
		expect(text).toContain("Owner access expired. Approve again.");
		expect(hasControl(test.root, "approve")).toBe(true);
		expect(text).not.toContain("projects/alpha");
	});

	it("reads the state and the issues again on reload", async () => {
		const test = await setup();
		test.api.issues.push({ ok: true, value: ownerIssuesFixture });
		control(test.root, "issues-reload").click();
		await settle();
		expect(test.api.calls).toEqual(["readState", "readState"]);
		expect(test.api.issueReads).toBe(2);
		expect(test.root.text()).toContain(
			"Capture stopped for projects/alpha: the vault database is full.",
		);
	});
});

describe("memory panel action refusals", () => {
	it("names the alias, the project and the grant when the target is gone", async () => {
		const test = await setup();
		const gone = { ok: false as const, error: { kind: "not_found" as const } };
		test.api.actResults.push(gone);
		control(test.root, "withdraw:github.com/example/alpha").click();
		await settle();
		expect(test.root.text()).toContain("The alias is no longer active.");
		test.api.actResults.push(gone);
		control(test.root, `project-state:${PROJECT_A}`).click();
		await settle();
		expect(test.root.text()).toContain("The project no longer exists.");
		test.api.actResults.push(gone);
		control(test.root, "revoke:grant-1").click();
		await settle();
		expect(test.root.text()).toContain("The grant is no longer live.");
	});

	it("names the budget values when the server refuses them", async () => {
		const test = await setup();
		test.api.actResults.push({
			ok: false,
			error: { kind: "invalid_request" },
		});
		control(test.root, "budget-daily").value = "5";
		control(test.root, "budget-save").click();
		await settle();
		expect(test.root.text()).toContain(
			"The server refused these budget values.",
		);
	});
});
