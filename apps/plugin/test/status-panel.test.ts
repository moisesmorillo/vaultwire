import { TFile } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceSession } from "../src/auth/device-session";
import type { OAuthTransportResponse } from "../src/infrastructure/oauth-transport";
import VaultwirePlugin from "../src/main";
import { SyncStatusPanel } from "../src/status-panel";
import { CoexistenceController } from "../src/sync/coexistence";
import { DesktopSyncController } from "../src/sync/desktop-sync";
import { DeviceJournal } from "../src/sync/device-journal";
import { SyncTransportError } from "../src/sync/remote-text";
import {
	projectSyncStatus,
	type SyncStatusProjection,
} from "../src/sync/sync-status";
import { FakeElement, fakeDocument, resetFakeDocument } from "../test/fake-dom";

/** Supplies the minimal safe status model needed by the visible panel. */
function makeStatus(): SyncStatusProjection {
	return {
		state: "pending",
		attention: [],
		coexistenceConfirmations: [],
		coexistenceEnabled: false,
		unavailablePaths: [],
		pendingPaths: [],
		capacity: "unknown",
		storageFailure: false,
		storageFailureStage: null,
		deleteResponseDiagnostic: null,
		failure: null,
		lastFailureAt: null,
		lastSuccessAt: null,
		counts: null,
		capacityWarnings: [],
	};
}

/** Opens a validated in-memory journal for real coexistence controller regressions. */
async function openJournal() {
	let persisted: unknown = null;
	return DeviceJournal.open({
		readState: async () => persisted,
		writeState: async (state) => {
			persisted = structuredClone(state);
		},
		readPayload: async () => new Uint8Array(),
		writePayload: async () => undefined,
	});
}

/** Projects durable controller state without granting it remote-head authority. */
function projectJournal(journal: Awaited<ReturnType<typeof openJournal>>) {
	return projectSyncStatus({
		state: journal.snapshot(),
		session: "connected",
		head: null,
		persisted: true,
		active: false,
		paused: false,
		revoked: false,
		coexistenceEnabled: true,
	});
}

/** Builds the synthetic authenticated transport response used by plugin composition tests. */
function makeTransportResponse(
	body: unknown,
	status = 200,
	extraHeaders: Record<string, string> = {},
): OAuthTransportResponse {
	return {
		status,
		headers: { "content-type": "application/json", ...extraHeaders },
		text: JSON.stringify(body),
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
	resetFakeDocument();
});

describe("SyncStatusPanel", () => {
	it("shows stable dismiss actions for each attention item and bulk dismissal", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const dismissed: string[] = [];
		let dismissAll = 0;
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: (key) => dismissed.push(key),
			dismissInformationalAttention: () => dismissAll++,
		});
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			attention: [
				{
					key: "stable-key-1",
					path: "notes/a.md",
					reason: "reason",
					informational: true,
					action: "open",
				},
				{
					key: "stable-key-2",
					path: "notes/a.md",
					reason: "other",
					informational: false,
					action: "open",
				},
			],
		});

		container.findButton("Dismiss notes/a.md: reason")?.click();
		container.findButton("Dismiss all informational attention")?.click();

		expect(dismissed).toEqual(["stable-key-1"]);
		expect(dismissAll).toBe(1);
	});

	it("opens only the indexed TFile through an Obsidian leaf", async () => {
		const plugin = new VaultwirePlugin({} as never, {} as never);
		const file = Object.assign(new TFile(), { path: "notes/indexed.md" });
		const opened: unknown[] = [];
		let createLeaf = false;
		Reflect.set(plugin, "app", {
			vault: { getAbstractFileByPath: () => file },
			workspace: {
				getLeaf: (newLeaf: boolean) => {
					createLeaf = newLeaf;
					return { openFile: async (value: unknown) => opened.push(value) };
				},
			},
		});

		await Reflect.apply(Reflect.get(plugin, "openAttentionPath"), plugin, [
			file.path,
		]);

		expect(createLeaf).toBe(true);
		expect(opened).toEqual([file]);
	});

	it("blocks mixed-case settings roots before indexed file lookup", async () => {
		const plugin = new VaultwirePlugin({} as never, {} as never);
		const path = ".OBSIDIAN/plugins/test.md";
		const file = Object.assign(new TFile(), { path });
		const getAbstractFileByPath = vi.fn(() => file);
		const notices: string[] = [];
		const opened: unknown[] = [];
		Reflect.set(plugin, "app", {
			vault: { getAbstractFileByPath },
			workspace: {
				getLeaf: () => ({
					openFile: async (value: unknown) => opened.push(value),
				}),
			},
		});
		Reflect.set(plugin, "notice", (message: string) => notices.push(message));

		await Reflect.apply(Reflect.get(plugin, "openAttentionPath"), plugin, [
			path,
		]);

		expect(getAbstractFileByPath).not.toHaveBeenCalled();
		expect(notices).toEqual([`Cannot open configuration path: ${path}`]);
		expect(opened).toEqual([]);
	});

	it.each([
		[".obsidian/plugins/test.md", "config"],
		["notes/missing.md", "missing"],
		["notes/folder", "folder"],
	])("shows a safe Open notice for %s", async (path) => {
		const plugin = new VaultwirePlugin({} as never, {} as never);
		const notices: string[] = [];
		const opened: unknown[] = [];
		Reflect.set(plugin, "app", {
			vault: {
				getAbstractFileByPath: (candidate: string) =>
					candidate === "notes/folder" ? { children: [] } : null,
			},
			workspace: {
				getLeaf: () => ({
					openFile: async (file: unknown) => opened.push(file),
				}),
			},
		});
		Reflect.set(plugin, "notice", (message: string) => notices.push(message));
		await Reflect.apply(Reflect.get(plugin, "openAttentionPath"), plugin, [
			path,
		]);

		expect(notices).toEqual([expect.stringContaining(path)]);
		expect(opened).toEqual([]);
	});
	it("keeps the active action focused after a status refresh", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, makeStatus());
		container.findButton("Show unsupported files")?.focus();

		panel.render(container as unknown as HTMLElement, makeStatus());

		expect(fakeDocument.activeElement).toBe(
			container.findButton("Show unsupported files"),
		);
	});

	it("moves focus from Pause to Resume after a pause status refresh", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, makeStatus());
		container.findButton("Pause")?.focus();

		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			state: "paused",
		});

		expect(fakeDocument.activeElement).toBe(container.findButton("Resume"));
	});

	it("tracks disclosure state on the file-list toggle", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => ["large.md"],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, makeStatus());
		const button = container.findButton("Show unsupported files");

		expect(button?.getAttribute("aria-expanded")).toBe("false");
		button?.click();
		expect(button?.getAttribute("aria-expanded")).toBe("true");
		button?.click();
		expect(button?.getAttribute("aria-expanded")).toBe("false");
	});

	it("shows safe confirmation actions and the coexistence risk notice", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const confirmed: string[] = [];
		const kept: string[] = [];
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: (id) => confirmed.push(id),
			keepServerState: (id) => kept.push(id),
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			coexistenceEnabled: true,
			unavailablePaths: ["notes/placeholder.md"],
			coexistenceConfirmations: [
				{
					id: "delete-id",
					kind: "delete",
					path: "notes/a.md",
					observed_epoch: null,
					observed_base: null,
					at: 1,
					unavailable: true,
					stale: true,
				},
				{
					id: "rename-id",
					kind: "rename",
					path: "notes/b.md",
					to: "notes/c.md",
					observed_epoch: null,
					observed_base: null,
					at: 2,
					unavailable: false,
					stale: false,
				},
			],
		});
		expect(
			container
				.texts()
				.some((text) =>
					text.includes("iCloud and this plugin write the same files"),
				),
		).toBe(true);
		expect(
			container
				.texts()
				.some((text) => text.includes("notes/placeholder.md: Unavailable")),
		).toBe(true);
		expect(container.findButton("Confirm delete notes/a.md")?.disabled).toBe(
			true,
		);
		container.findButton("Keep server state notes/a.md")?.click();
		container.findButton("Confirm rename notes/b.md to notes/c.md")?.click();
		expect(kept).toEqual(["delete-id"]);
		expect(confirmed).toEqual(["rename-id"]);
	});

	it("renders bounded diagnostics and UTC cycle times without service measurements", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			failure: {
				transportClass: "4xx",
				code: "admission_limited",
				retryAfterSeconds: "30",
			},
			lastFailureAt: "2026-11-09T12:00:00.000Z",
			lastSuccessAt: "2026-11-09T11:59:00.000Z",
		});

		const rendered = container.texts().join(" ");
		expect(rendered).toContain("4xx");
		expect(rendered).toContain("admission_limited");
		expect(rendered).toContain("retry in 30 s");
		expect(rendered).toContain("2026-11-09T12:00:00.000Z");
		expect(rendered).toContain("2026-11-09T11:59:00.000Z");
		expect(rendered).not.toContain("Service measurements");
	});

	it("shows a network class without any host failure detail", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			failure: {
				transportClass: "network",
				code: null,
				retryAfterSeconds: null,
			},
		});

		const rendered = container.texts().join(" ");
		expect(rendered).toContain("network");
		expect(rendered).not.toContain("retry in");
		expect(rendered).not.toContain("private.test");
		expect(rendered).not.toContain("secret");
	});

	it("renders bounded retry timing from a real failed sync cycle", async () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const failure: { value: SyncTransportError | null } = { value: null };
		let shouldFail = true;
		const controller = new DesktopSyncController({
			cycle: async () => {
				if (shouldFail)
					throw new SyncTransportError(429, "admission_limited", null, "30");
			},
			host: {
				setTimeout: () => 1,
				clearTimeout: () => undefined,
				setInterval: () => 1,
				clearInterval: () => undefined,
			},
			onError: (error) => {
				if (error instanceof SyncTransportError) failure.value = error;
			},
		});
		await controller.syncNow().catch(() => undefined);
		await controller.waitForIdle();
		if (!failure.value)
			throw new Error("Sync controller did not report its failure");
		const status = projectSyncStatus({
			state: await openJournal().then((journal) => journal.snapshot()),
			session: "connected",
			head: null,
			persisted: true,
			active: false,
			failure: {
				transportClass: "4xx",
				code: failure.value.code,
				retryAfterSeconds: failure.value.retryAfter,
			},
			paused: false,
			revoked: false,
		});
		new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		}).render(container as unknown as HTMLElement, status);

		const failureParagraph = container
			.texts()
			.find((text) => text.includes("Sync request failed."));
		expect(failureParagraph).toContain("4xx");
		expect(failureParagraph).toContain("admission_limited");
		expect(failureParagraph).toContain("retry in 30 s");
		shouldFail = false;
		await controller.syncNow();
		const recovered = projectSyncStatus({
			state: await openJournal().then((journal) => journal.snapshot()),
			session: "connected",
			head: null,
			persisted: true,
			active: false,
			failure: null,
			paused: false,
			revoked: false,
		});
		new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		}).render(container as unknown as HTMLElement, recovered);
		expect(container.texts().some((text) => text.includes("retry in"))).toBe(
			false,
		);
	});

	it("projects and renders live composition state through a 429 failure and recovery", async () => {
		vi.stubGlobal("window", {
			setTimeout: () => 1,
			clearTimeout: () => undefined,
			setInterval: () => 2,
			clearInterval: () => undefined,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		});
		vi.stubGlobal("document", {
			...fakeDocument,
			visibilityState: "visible",
			hasFocus: () => true,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		});
		const plugin = new VaultwirePlugin({} as never, {} as never);
		const journal = await openJournal();
		let rejectNextSummary = true;
		const session = {
			requestResponse: async (url: string): Promise<OAuthTransportResponse> => {
				const path = new URL(url).pathname;
				if (path === "/v1/vault" && rejectNextSummary) {
					rejectNextSummary = false;
					return makeTransportResponse(
						{
							error: "admission_limited",
							message: "The vault cannot accept another operation now.",
						},
						429,
						{ "retry-after": "30" },
					);
				}
				if (path === "/v1/vault")
					return makeTransportResponse({
						epoch: "c".repeat(32),
						head_seq: 0,
						counts: { live: 0, deleted: 0 },
						limits: {
							manifest_page: 256,
							feed_page: 1000,
							text_bytes: 1_000_000,
							blob_bytes: 25_000_000,
						},
						capacity: {
							database_bytes: 512,
							database_limit_bytes: 2_000_000_000,
							live_file_limit: 10_000,
							history_pressure_bytes: 0,
							referenced_blob_bytes: 0,
						},
						attention: [],
					});
				if (path === "/v1/manifest")
					return makeTransportResponse({
						epoch: "c".repeat(32),
						head_seq: 0,
						entries: [],
						next_page: null,
					});
				if (path === "/v1/changes")
					return makeTransportResponse({
						epoch: "c".repeat(32),
						head_seq: 0,
						entries: [],
					});
				throw new Error(`Unexpected status test request: ${path}`);
			},
			close: () => undefined,
		};
		const vault = {
			getFiles: () => [],
			getAbstractFileByPath: () => null,
			on: () => ({}),
			offref: () => undefined,
			adapter: {
				stat: async () => null,
				list: async () => ({ files: [], folders: [] }),
				readBinary: async () => new ArrayBuffer(0),
				writeBinary: async () => undefined,
				remove: async () => undefined,
			},
		};
		Reflect.set(plugin, "app", { vault });
		Reflect.set(plugin, "journal", journal);
		Reflect.set(plugin, "session", session as unknown as DeviceSession);
		Reflect.set(plugin, "sessionStatus", "connected");
		/** Reads the projection created by the real plugin composition owner. */
		const getStatus = (): SyncStatusProjection | null =>
			Reflect.apply(
				Reflect.get(plugin, "syncStatus") as () => SyncStatusProjection | null,
				plugin,
				[],
			);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		/** Renders the plugin's current composed projection and returns that projection. */
		const render = () => {
			const status = getStatus();
			if (!status) throw new Error("Plugin status projection was unavailable");
			panel.render(container as unknown as HTMLElement, status);
			return status;
		};

		const unknown = render();
		expect(unknown).not.toHaveProperty("backup");
		expect(unknown.capacity).toBe("unknown");
		expect(container.texts()).toContain("Capacity: unknown.");
		expect(container.texts().some((text) => text.includes("Backup:"))).toBe(
			false,
		);

		Reflect.apply(Reflect.get(plugin, "startSync") as () => void, plugin, []);
		const controller = Reflect.get(
			plugin,
			"desktopSync",
		) as DesktopSyncController;
		await controller.waitForIdle();
		const failed = render();
		expect(failed.failure).toEqual({
			transportClass: "4xx",
			code: "admission_limited",
			retryAfterSeconds: "30",
		});
		const failureParagraph = container
			.texts()
			.find((text) => text.includes("Sync request failed."));
		expect(failureParagraph).toContain("4xx");
		expect(failureParagraph).toContain("admission_limited");
		expect(failureParagraph).toContain("retry in 30 s");

		await controller.syncNow();
		const recovered = render();
		expect(recovered.failure).toBeNull();
		expect(recovered.capacity).toEqual({ used: 512, limit: 2_000_000_000 });
		expect(container.texts()).toContain(
			"Capacity: 512 of 2000000000 bytes used.",
		);
		expect(container.texts().some((text) => text.includes("retry in"))).toBe(
			false,
		);
		expect(container.texts().some((text) => text.includes("Backup:"))).toBe(
			false,
		);
		plugin.onunload();
	});

	it("shows both coexistence counts when either controller count is non-zero", async () => {
		vi.stubGlobal("document", fakeDocument);
		const journal = await openJournal();
		const unavailable = new Set<string>();
		const controller = new CoexistenceController(
			journal,
			{
				isUnavailable: async (path) => unavailable.has(path),
				size: async () => null,
			},
			() => true,
			() => 100,
		);
		const container = new FakeElement("div");
		/** Renders the current durable controller state in the panel. */
		const render = () =>
			new SyncStatusPanel({
				syncNow: () => undefined,
				pause: () => undefined,
				resume: () => undefined,
				reconnect: () => undefined,
				openPath: () => undefined,
				unsupportedFiles: () => [],
				excludedFiles: () => [],
				confirmCoexistence: () => undefined,
				keepServerState: () => undefined,
				dismissAttention: () => undefined,
				dismissInformationalAttention: () => undefined,
			}).render(container as unknown as HTMLElement, projectJournal(journal));
		/** Finds the single optional coexistence count paragraph. */
		const summary = () =>
			container
				.texts()
				.filter((text) => text.startsWith("Coexistence confirmations:"));

		await controller.observe({ type: "delete", path: "notes/confirm.md" });
		unavailable.add("notes/placeholder.md");
		await controller.observe({
			type: "create",
			path: "notes/placeholder.md.icloud",
		});
		render();
		expect(summary()).toHaveLength(1);
		expect(summary()[0]).toBe(
			"Coexistence confirmations: 1. Unavailable paths: 1.",
		);
		expect(
			container.findButton("Confirm delete notes/confirm.md")?.disabled,
		).toBe(true);

		await controller.keepServerState(
			journal.snapshot().coexistence_confirmations[0]?.id ?? "missing",
		);
		render();
		expect(summary()).toHaveLength(1);
		expect(summary()[0]).toBe(
			"Coexistence confirmations: 0. Unavailable paths: 1.",
		);
		unavailable.delete("notes/placeholder.md");
		await controller.observe({
			type: "create",
			path: "notes/placeholder.md.icloud",
		});
		render();
		expect(summary()).toHaveLength(0);
	});

	it("shows confirmation-only counts and clears the summary when durable state clears", async () => {
		vi.stubGlobal("document", fakeDocument);
		const journal = await openJournal();
		const controller = new CoexistenceController(
			journal,
			{ isUnavailable: async () => false, size: async () => null },
			() => true,
			() => 100,
		);
		const container = new FakeElement("div");
		/** Renders the current durable controller state in the panel. */
		const render = () =>
			new SyncStatusPanel({
				syncNow: () => undefined,
				pause: () => undefined,
				resume: () => undefined,
				reconnect: () => undefined,
				openPath: () => undefined,
				unsupportedFiles: () => [],
				excludedFiles: () => [],
				confirmCoexistence: () => undefined,
				keepServerState: () => undefined,
				dismissAttention: () => undefined,
				dismissInformationalAttention: () => undefined,
			}).render(container as unknown as HTMLElement, projectJournal(journal));

		await controller.observe({
			type: "rename",
			path: "notes/a.md",
			to: "notes/b.md",
		});
		render();
		expect(
			container
				.texts()
				.filter((text) => text.startsWith("Coexistence confirmations:")),
		).toHaveLength(1);
		expect(
			container
				.texts()
				.find((text) => text.startsWith("Coexistence confirmations:")),
		).toBe("Coexistence confirmations: 1. Unavailable paths: 0.");
		await controller.keepServerState(
			journal.snapshot().coexistence_confirmations[0]?.id ?? "missing",
		);
		render();
		expect(
			container
				.texts()
				.some((text) => text.startsWith("Coexistence confirmations:")),
		).toBe(false);
	});

	it("does not render a Rebuild action", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel({
			syncNow: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			reconnect: () => undefined,
			openPath: () => undefined,
			unsupportedFiles: () => [],
			excludedFiles: () => [],
			confirmCoexistence: () => undefined,
			keepServerState: () => undefined,
			dismissAttention: () => undefined,
			dismissInformationalAttention: () => undefined,
		});
		panel.render(container as unknown as HTMLElement, makeStatus());

		expect(container.findButton("Rebuild local index")).toBeNull();
		expect(
			container.texts().some((text) => text === "Capacity: unknown."),
		).toBe(true);
		expect(container.texts().some((text) => text.includes("Backup:"))).toBe(
			false,
		);
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			capacity: { used: 512, limit: 4096 },
		});
		expect(
			container
				.texts()
				.some((text) => text === "Capacity: 512 of 4096 bytes used."),
		).toBe(true);
	});
});

/** Builds the panel actions with one spy for each, so a test can read each request. */
function makeActions(
	files: { unsupported?: string[]; excluded?: string[] } = {},
) {
	return {
		syncNow: vi.fn(),
		pause: vi.fn(),
		resume: vi.fn(),
		reconnect: vi.fn(),
		openPath: vi.fn(),
		unsupportedFiles: vi.fn(() => files.unsupported ?? []),
		excludedFiles: vi.fn(() => files.excluded ?? []),
		confirmCoexistence: vi.fn(),
		keepServerState: vi.fn(),
		dismissAttention: vi.fn(),
		dismissInformationalAttention: vi.fn(),
	};
}

/** Builds one coexistence confirmation with the fields that the panel reads. */
function makeConfirmation(
	overrides: Partial<SyncStatusProjection["coexistenceConfirmations"][number]>,
): SyncStatusProjection["coexistenceConfirmations"][number] {
	return {
		id: "confirmation-id",
		kind: "delete",
		path: "notes/a.md",
		observed_epoch: null,
		observed_base: null,
		at: 1,
		unavailable: false,
		stale: false,
		...overrides,
	} as SyncStatusProjection["coexistenceConfirmations"][number];
}

describe("SyncStatusPanel contract", () => {
	it("renders server counts, capacity warnings and the journal failure", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			{
				...makeStatus(),
				counts: { live: 12, deleted: 3 },
				capacityWarnings: ["storage_high", "history_reduced"],
				storageFailure: true,
			},
		);
		const rendered = container.texts().join("\n");
		expect(rendered).toContain("Server files: 12 live, 3 deleted.");
		expect(rendered).toContain("Server capacity warning: storage_high");
		expect(rendered).toContain("Server capacity warning: history_reduced");
		expect(rendered).toContain(
			"Local sync state could not be verified. Publishing is paused.",
		);
	});

	it("lists excluded files only after the owner asks", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions({ excluded: ["workspace.json", "cache/a"] });
		new SyncStatusPanel(actions).render(
			container as unknown as HTMLElement,
			makeStatus(),
		);
		expect(actions.excludedFiles).not.toHaveBeenCalled();
		expect(container.texts()).not.toContain("workspace.json");
		const button = container.findButton("Show excluded files");
		expect(button?.getAttribute("aria-expanded")).toBe("false");
		button?.click();
		expect(actions.excludedFiles).toHaveBeenCalledOnce();
		expect(button?.getAttribute("aria-expanded")).toBe("true");
		expect(container.texts()).toContain("workspace.json");
		expect(container.texts()).toContain("cache/a");
		button?.click();
		expect(container.texts()).not.toContain("workspace.json");
	});

	it("shows Reconnect only for a revoked or disconnected device", () => {
		vi.stubGlobal("document", fakeDocument);
		const states: Array<[SyncStatusProjection["state"], boolean]> = [
			["revoked", true],
			["disconnected", true],
			["paused", false],
			["attention", false],
			["syncing", false],
			["pending", false],
			["settled", false],
		];
		for (const [state, shown] of states) {
			const container = new FakeElement("div");
			const actions = makeActions();
			new SyncStatusPanel(actions).render(container as unknown as HTMLElement, {
				...makeStatus(),
				state,
			});
			expect(container.findButton("Reconnect") !== null, state).toBe(shown);
			container.findButton("Reconnect")?.click();
			expect(actions.reconnect, state).toHaveBeenCalledTimes(shown ? 1 : 0);
		}
	});

	it("keeps Sync now enabled and sends Pause or Resume by state", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions();
		const panel = new SyncStatusPanel(actions);
		panel.render(container as unknown as HTMLElement, makeStatus());
		expect(container.findButton("Sync now")?.disabled).toBe(false);
		container.findButton("Sync now")?.click();
		expect(container.findButton("Resume")).toBeNull();
		container.findButton("Pause")?.click();
		expect(actions.syncNow).toHaveBeenCalledOnce();
		expect(actions.pause).toHaveBeenCalledOnce();
		expect(actions.resume).not.toHaveBeenCalled();
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			state: "paused",
		});
		expect(container.findButton("Pause")).toBeNull();
		expect(container.findButton("Sync now")?.disabled).toBe(false);
		container.findButton("Resume")?.click();
		expect(actions.resume).toHaveBeenCalledOnce();
	});

	it("opens pending and attention paths and dismisses by stable key", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions();
		new SyncStatusPanel(actions).render(container as unknown as HTMLElement, {
			...makeStatus(),
			pendingPaths: ["notes/pending.md"],
			attention: [
				{
					key: "key-1",
					path: "notes/held.md",
					reason: "Rejected operation retained for recovery",
					informational: false,
					action: "open",
				},
			],
		});
		expect(container.texts().join("\n")).toContain("notes/held.md");
		expect(container.texts().join("\n")).toContain(
			"Rejected operation retained for recovery",
		);
		container.findButton("Open pending file notes/pending.md")?.click();
		container.findButton("Open notes/held.md")?.click();
		container
			.findButton(
				"Dismiss notes/held.md: Rejected operation retained for recovery",
			)
			?.click();
		expect(actions.openPath.mock.calls).toEqual([
			["notes/pending.md"],
			["notes/held.md"],
		]);
		expect(actions.dismissAttention.mock.calls).toEqual([["key-1"]]);
		expect(
			container.findButton("Dismiss all informational attention"),
		).toBeNull();
	});

	it("describes each confirmation by priority and guards its confirm action", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions();
		new SyncStatusPanel(actions).render(container as unknown as HTMLElement, {
			...makeStatus(),
			coexistenceConfirmations: [
				makeConfirmation({
					id: "unavailable",
					path: "notes/held.md",
					unavailable: true,
					stale: true,
					stale_reason: "No live source revision was observed.",
				}),
				makeConfirmation({
					id: "stale-reason",
					path: "notes/stale.md",
					stale: true,
					stale_reason: "The observed source revision changed.",
				}),
				makeConfirmation({
					id: "stale-default",
					path: "notes/old.md",
					stale: true,
				}),
				makeConfirmation({
					id: "rename",
					kind: "rename",
					path: "notes/from.md",
					to: "notes/to.md",
				}),
				makeConfirmation({ id: "delete", path: "notes/gone.md" }),
			],
		});
		const rendered = container.texts().join("\n");
		expect(rendered).toContain(
			"notes/held.md: Unavailable while iCloud holds a placeholder.",
		);
		expect(rendered).not.toContain("No live source revision was observed.");
		expect(rendered).toContain(
			"notes/stale.md: The observed source revision changed.",
		);
		expect(rendered).toContain(
			"notes/old.md: Original revision is no longer current.",
		);
		expect(rendered).toContain("notes/from.md to notes/to.md");
		expect(rendered).toContain("notes/gone.md");
		expect(container.findButton("Confirm delete notes/held.md")?.disabled).toBe(
			true,
		);
		expect(
			container.findButton("Confirm delete notes/stale.md")?.disabled,
		).toBe(true);
		expect(container.findButton("Confirm delete notes/old.md")?.disabled).toBe(
			true,
		);
		expect(
			container.findButton("Confirm rename notes/from.md to notes/to.md")
				?.disabled,
		).toBe(false);
		expect(container.findButton("Confirm delete notes/gone.md")?.disabled).toBe(
			false,
		);
		for (const path of [
			"notes/held.md",
			"notes/stale.md",
			"notes/old.md",
			"notes/from.md",
			"notes/gone.md",
		])
			expect(
				container.findButton(`Keep server state ${path}`)?.disabled,
				path,
			).toBe(false);
		container.findButton("Confirm delete notes/held.md")?.click();
		container.findButton("Confirm delete notes/gone.md")?.click();
		container.findButton("Keep server state notes/old.md")?.click();
		expect(actions.confirmCoexistence.mock.calls).toEqual([["delete"]]);
		expect(actions.keepServerState.mock.calls).toEqual([["stale-default"]]);
	});

	it("gives each action a button type, a label and a focus identity", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			{
				...makeStatus(),
				state: "disconnected",
				pendingPaths: ["notes/pending.md"],
				coexistenceConfirmations: [makeConfirmation({ id: "delete" })],
				attention: [
					{
						key: "key-1",
						path: "notes/a.md",
						reason: "Local text met newer remote content",
						informational: true,
						action: "open",
					},
				],
			},
		);
		const buttons = container.querySelectorAll("button");
		expect(buttons.length).toBeGreaterThanOrEqual(11);
		for (const button of buttons) {
			const label = button.getAttribute("aria-label");
			expect(button.type, label ?? "").toBe("button");
			expect(label, button.textContent).toBeTruthy();
			expect(button.getAttribute("data-focus-id"), label ?? "").toBeTruthy();
		}
		const focusIds = buttons.map((button) =>
			button.getAttribute("data-focus-id"),
		);
		expect(new Set(focusIds).size).toBe(focusIds.length);
	});

	it("shows a safe notice when the leaf cannot open an indexed file", async () => {
		const plugin = new VaultwirePlugin({} as never, {} as never);
		const file = Object.assign(new TFile(), { path: "notes/locked.md" });
		const notices: string[] = [];
		Reflect.set(plugin, "app", {
			vault: { getAbstractFileByPath: () => file },
			workspace: {
				getLeaf: () => ({
					openFile: async () => {
						throw new Error("host detail that must stay private");
					},
				}),
			},
		});
		Reflect.set(plugin, "notice", (message: string) => notices.push(message));

		await Reflect.apply(Reflect.get(plugin, "openAttentionPath"), plugin, [
			file.path,
		]);

		expect(notices).toEqual(["Could not open path: notes/locked.md"]);
	});
});
