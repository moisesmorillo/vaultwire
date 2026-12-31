import { getAttentionKey } from "@plugin/sync/attention";
import { createPluginText } from "@plugin/ui/texts";
import { TFile } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceSession } from "../src/auth/device-session";
import type { OAuthTransportResponse } from "../src/infrastructure/oauth-transport";
import { SyncTransport } from "../src/infrastructure/sync-transport";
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

/** Detail lines of the row of one path, or undefined when the path has no row. */
function itemLines(container: FakeElement, path: string): string[] | undefined {
	const row = container
		.querySelectorAll(".vw-item")
		.find((item) => item.querySelector("b")?.textContent === path);
	return row?.querySelectorAll("span").map((line) => line.textContent);
}

/** Value of one fact of the panel by its visible label, or undefined when it is absent. */
function fact(container: FakeElement, label: string): string | undefined {
	const facts = container.querySelector("dl")?.children ?? [];
	const index = facts.findIndex(
		(element) => element.tagName === "dt" && element.textContent === label,
	);
	return index < 0 ? undefined : facts[index + 1]?.textContent;
}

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
		[
			".obsidian/plugins/test.md",
			"Cannot open configuration path: .obsidian/plugins/test.md",
		],
		[
			"notes/missing.md",
			"Cannot open missing or non-file path: notes/missing.md",
		],
		["notes/folder", "Cannot open missing or non-file path: notes/folder"],
	])("shows a safe Open notice for %s", async (path, notice) => {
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

		expect(notices).toEqual([notice]);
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
		panel.renderHero(
			container as unknown as HTMLElement,
			makeStatus(),
			"Studio Mac",
		);
		const pause = container.findButton("Pause");
		expect(pause).not.toBeNull();
		pause?.focus();

		panel.renderHero(
			container as unknown as HTMLElement,
			{ ...makeStatus(), state: "paused" },
			"Studio Mac",
		);

		const resume = container.findButton("Resume");
		expect(resume).not.toBeNull();
		expect(fakeDocument.activeElement).toBe(resume);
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
		expect(itemLines(container, "notes/placeholder.md")).toEqual([
			"Unavailable while iCloud holds a placeholder.",
		]);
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
		expect(
			container
				.querySelectorAll("time")
				.map((time) => time.getAttribute("datetime")),
		).toEqual(["2026-11-09T11:59:00.000Z", "2026-11-09T12:00:00.000Z"]);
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
		expect(fact(container, "Capacity")).toBe("Unknown");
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
		expect(recovered.capacity).toEqual({
			used: 512,
			limit: 2_000_000_000,
			attachmentBytes: 0,
			fileLimit: 10_000,
		});
		expect(
			capacityLine(container, "database")?.querySelector(".vw-capacity-value")
				?.textContent,
		).toBe("less than 0.1 MB of 2 GB");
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
		expect(fact(container, "Capacity")).toBe("Unknown");
		expect(container.texts().some((text) => text.includes("Backup:"))).toBe(
			false,
		);
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			capacity: { used: 512, limit: 4096, attachmentBytes: 0, fileLimit: 7 },
		});
		expect(fact(container, "Capacity")).toBeUndefined();
		expect(
			capacityLine(container, "database")?.querySelector(".vw-capacity-value")
				?.textContent,
		).toBe("less than 0.1 MB of less than 0.1 MB");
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
		expect(fact(container, "Deleted files on the server")).toBe("3");
		expect(rendered).toContain("Storage is almost full.");
		expect(rendered).toContain("The server removed old history to save space.");
		expect(rendered).not.toContain("storage_high");
		expect(rendered).not.toContain("history_reduced");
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
		expect(button?.isVisible()).toBe(true);
		expect(button?.hidden).toBe(false);
		expect(button?.textContent).toBe("Show excluded files");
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
			new SyncStatusPanel(actions).renderHero(
				container as unknown as HTMLElement,
				{ ...makeStatus(), state },
				"Studio Mac",
			);
			expect(container.getAttribute("data-state"), state).toBe(state);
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
		panel.renderHero(
			container as unknown as HTMLElement,
			makeStatus(),
			"Studio Mac",
		);
		expect(container.findButton("Sync now")?.disabled).toBe(false);
		container.findButton("Sync now")?.click();
		expect(container.findButton("Resume")).toBeNull();
		container.findButton("Pause")?.click();
		expect(actions.syncNow).toHaveBeenCalledOnce();
		expect(actions.pause).toHaveBeenCalledOnce();
		expect(actions.resume).not.toHaveBeenCalled();
		panel.renderHero(
			container as unknown as HTMLElement,
			{ ...makeStatus(), state: "paused" },
			"Studio Mac",
		);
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
		expect(itemLines(container, "notes/held.md")).toEqual([
			"Local delete",
			"Unavailable while iCloud holds a placeholder.",
		]);
		expect(container.texts().join("\n")).not.toContain(
			"No live source revision was observed.",
		);
		expect(itemLines(container, "notes/stale.md")).toEqual([
			"Local delete",
			"The observed source revision changed.",
		]);
		expect(itemLines(container, "notes/old.md")).toEqual([
			"Local delete",
			"Original revision is no longer current.",
		]);
		expect(itemLines(container, "notes/from.md")).toEqual([
			"Local rename to notes/to.md",
		]);
		expect(itemLines(container, "notes/gone.md")).toEqual(["Local delete"]);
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
		const hero = new FakeElement("div");
		const status: SyncStatusProjection = {
			...makeStatus(),
			state: "disconnected",
			pendingPaths: ["notes/pending.md"],
			coexistenceConfirmations: [
				makeConfirmation({ id: "delete" }),
				makeConfirmation({ id: "delete-again" }),
			],
			attention: [
				{
					key: "key-1",
					path: "notes/a.md",
					reason: "Local text met newer remote content",
					informational: true,
					action: "open",
				},
			],
		};
		const panel = new SyncStatusPanel(makeActions());
		panel.renderHero(hero as unknown as HTMLElement, status, "Studio Mac");
		panel.render(container as unknown as HTMLElement, status);
		const buttons = [
			...hero.querySelectorAll("button"),
			...container.querySelectorAll("button"),
		];
		expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
			"Pause",
			"Sync now",
			"Reconnect",
			"Keep server state notes/a.md",
			"Confirm delete notes/a.md",
			"Keep server state notes/a.md",
			"Confirm delete notes/a.md",
			"Open notes/a.md",
			"Dismiss notes/a.md: Local text met newer remote content",
			"Dismiss all informational attention",
			"Open pending file notes/pending.md",
			"Show unsupported files",
			"Show excluded files",
		]);
		for (const button of buttons) {
			const label = button.getAttribute("aria-label");
			expect(button.type, label ?? "").toBe("button");
			expect(label, button.textContent).toBeTruthy();
			expect(label, "the name holds the visible text").toContain(
				button.textContent,
			);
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

	it("keeps an open file list open, with its paths, after a status refresh", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions({ unsupported: ["media/large.mov"] });
		const panel = new SyncStatusPanel(actions);
		panel.render(container as unknown as HTMLElement, makeStatus());
		container.findButton("Show unsupported files")?.click();
		expect(container.texts()).toContain("media/large.mov");

		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			state: "syncing",
		});

		const button = container.findButton("Show unsupported files");
		expect(button?.getAttribute("aria-expanded")).toBe("true");
		expect(container.texts()).toContain("media/large.mov");
		expect(actions.unsupportedFiles).toHaveBeenCalledOnce();
		expect(
			container
				.findButton("Show excluded files")
				?.getAttribute("aria-expanded"),
		).toBe("false");
		const list = container.querySelector(
			`[id="${button?.getAttribute("aria-controls")}"]`,
		);
		expect(list?.tagName).toBe("ul");
		expect(list?.hidden).toBe(false);
		button?.click();
		panel.render(container as unknown as HTMLElement, makeStatus());
		expect(container.texts()).not.toContain("media/large.mov");
	});

	it("says that an opened file list is empty", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			makeStatus(),
		);
		expect(container.texts()).not.toContain("No files.");
		container.findButton("Show excluded files")?.click();
		expect(container.texts()).toContain("No files.");
	});

	it("names each state in the hero, with the device name and no percentage", () => {
		vi.stubGlobal("document", fakeDocument);
		const names: Array<[SyncStatusProjection["state"], string, string]> = [
			["settled", "Up to date", ""],
			["syncing", "Syncing", "is-live is-busy"],
			["pending", "Changes pending", ""],
			["paused", "Paused", ""],
			["attention", "Needs attention", "is-warning"],
			["disconnected", "Disconnected", ""],
			["revoked", "Access revoked", "is-danger"],
		];
		for (const [state, name, dialState] of names) {
			const hero = new FakeElement("div");
			const panel = new SyncStatusPanel(makeActions());
			const status = { ...makeStatus(), state };
			panel.renderHero(hero as unknown as HTMLElement, status, "Studio Mac");
			expect(panel.describeState(status), state).toBe(name);
			expect(hero.querySelector("h3")?.textContent, state).toBe(name);
			expect(hero.texts(), state).toContain("Studio Mac");
			expect(hero.querySelector(".vw-dial")?.className, state).toBe(
				`vw-dial ${dialState}`.trim(),
			);
			expect(hero.textContent, state).not.toMatch(/%|\d/);
			expect(hero.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
				"true",
			);
		}
	});

	it("says that nothing needs attention only when that is true", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions());
		panel.render(container as unknown as HTMLElement, makeStatus());
		expect(container.texts()).toContain("Nothing needs your attention.");
		for (const status of [
			{ ...makeStatus(), pendingPaths: ["notes/a.md"] },
			{ ...makeStatus(), storageFailure: true },
			{
				...makeStatus(),
				failure: {
					transportClass: "network" as const,
					code: null,
					retryAfterSeconds: null,
				},
			},
		]) {
			panel.render(container as unknown as HTMLElement, status);
			expect(container.texts()).not.toContain("Nothing needs your attention.");
		}
	});

	it("renders Spanish texts and keeps the reason identifier for the dismissal", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const hero = new FakeElement("div");
		const actions = makeActions();
		const panel = new SyncStatusPanel(actions, createPluginText("es"));
		const status: SyncStatusProjection = {
			...makeStatus(),
			state: "attention",
			capacity: {
				used: 1_234_567,
				limit: 2_000_000_000,
				attachmentBytes: 0,
				fileLimit: 10_000,
			},
			attention: [
				{
					key: getAttentionKey({
						path: "notas/a.md",
						reason: "Local text met newer remote content",
					}),
					path: "notas/a.md",
					reason: "Local text met newer remote content",
					informational: true,
					action: "open",
				},
				{
					key: "key-2",
					path: "notas/b.md",
					reason: "conflict_unknown_code",
					informational: false,
					action: "open",
				},
			],
		};
		panel.renderHero(hero as unknown as HTMLElement, status, "Mac de prueba");
		panel.render(container as unknown as HTMLElement, status);
		expect(hero.querySelector("h3")?.textContent).toBe("Requiere atención");
		expect(hero.findButton("Sincronizar ahora")).not.toBeNull();
		expect(hero.findButton("Pausar")).not.toBeNull();
		expect(itemLines(container, "notas/a.md")).toEqual([
			"El texto local entró en conflicto con una versión remota más reciente",
		]);
		expect(itemLines(container, "notas/b.md")).toEqual([
			"conflict_unknown_code",
		]);
		expect(
			capacityLine(container, "database")?.querySelector(".vw-capacity-value")
				?.textContent,
		).toBe("1,2 MB de 2 GB");
		container
			.findButton(
				"Descartar notas/a.md: El texto local entró en conflicto con una versión remota más reciente",
			)
			?.click();
		expect(actions.dismissAttention.mock.calls).toEqual([
			[
				JSON.stringify([
					"notas/a.md",
					"Local text met newer remote content",
					null,
				]),
			],
		]);
		expect(
			container.findButton("Descartar todos los avisos informativos"),
		).not.toBeNull();
		expect(container.textContent).not.toContain("Local text met");
	});
	it("blocks Confirm rename for an unavailable or a stale observation", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions();
		new SyncStatusPanel(actions).render(container as unknown as HTMLElement, {
			...makeStatus(),
			coexistenceConfirmations: [
				makeConfirmation({
					id: "rename-held",
					kind: "rename",
					path: "notes/held.md",
					to: "notes/held-to.md",
					unavailable: true,
				}),
				makeConfirmation({
					id: "rename-stale",
					kind: "rename",
					path: "notes/stale.md",
					to: "notes/stale-to.md",
					stale: true,
				}),
				makeConfirmation({
					id: "rename-ready",
					kind: "rename",
					path: "notes/ready.md",
					to: "notes/ready-to.md",
				}),
			],
		});
		const held = container.findButton(
			"Confirm rename notes/held.md to notes/held-to.md",
		);
		const stale = container.findButton(
			"Confirm rename notes/stale.md to notes/stale-to.md",
		);
		const ready = container.findButton(
			"Confirm rename notes/ready.md to notes/ready-to.md",
		);
		expect([held?.disabled, stale?.disabled, ready?.disabled]).toEqual([
			true,
			true,
			false,
		]);
		held?.click();
		stale?.click();
		expect(actions.confirmCoexistence).not.toHaveBeenCalled();
		ready?.click();
		expect(actions.confirmCoexistence.mock.calls).toEqual([["rename-ready"]]);
		expect(itemLines(container, "notes/held.md")).toEqual([
			"Local rename to notes/held-to.md",
			"Unavailable while iCloud holds a placeholder.",
		]);
	});

	it("blocks Confirm delete for an item that is unavailable but not stale", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const actions = makeActions();
		new SyncStatusPanel(actions).render(container as unknown as HTMLElement, {
			...makeStatus(),
			coexistenceConfirmations: [
				makeConfirmation({
					id: "held",
					path: "notes/held.md",
					unavailable: true,
					stale: false,
				}),
				makeConfirmation({
					id: "stale",
					path: "notes/stale.md",
					unavailable: false,
					stale: true,
				}),
			],
		});
		const held = container.findButton("Confirm delete notes/held.md");
		const stale = container.findButton("Confirm delete notes/stale.md");
		expect([held?.disabled, stale?.disabled]).toEqual([true, true]);
		held?.click();
		stale?.click();
		expect(actions.confirmCoexistence).not.toHaveBeenCalled();
		container.findButton("Keep server state notes/held.md")?.click();
		expect(actions.keepServerState.mock.calls).toEqual([["held"]]);
	});

	it("shows the coexistence risk notice only while the mode is on", () => {
		vi.stubGlobal("document", fakeDocument);
		const risk =
			"iCloud and this plugin write the same files. Text hash checks protect concurrent edits. Binary writes have a best-effort protection window.";
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions());
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			coexistenceEnabled: false,
		});
		expect(container.texts()).not.toContain(risk);
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			coexistenceEnabled: true,
		});
		expect(container.texts()).toContain(risk);
	});

	it("does not say that nothing needs attention for a blocked state or a warning", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions());
		const calm = "Nothing needs your attention.";
		for (const state of ["settled", "syncing", "pending"] as const) {
			panel.render(container as unknown as HTMLElement, {
				...makeStatus(),
				state,
			});
			expect(container.texts(), state).toContain(calm);
		}
		for (const state of [
			"revoked",
			"disconnected",
			"paused",
			"attention",
			"backup failed",
		] as const) {
			panel.render(container as unknown as HTMLElement, {
				...makeStatus(),
				state,
			});
			expect(container.texts(), state).not.toContain(calm);
		}
		for (const [code, sentence] of [
			["storage_high", "Storage is almost full."],
			["capacity_exceeded", "The storage or the file count is at its limit."],
		] as const) {
			panel.render(container as unknown as HTMLElement, {
				...makeStatus(),
				state: "settled",
				capacityWarnings: [code],
			});
			expect(container.texts(), code).not.toContain(calm);
			expect(container.texts(), code).toContain(sentence);
		}
	});

	it("makes Resume the primary action while paused and keeps Sync now enabled", () => {
		vi.stubGlobal("document", fakeDocument);
		/** Accessible names of the filled primary buttons of the hero for one state. */
		const primary = (state: SyncStatusProjection["state"]) => {
			const hero = new FakeElement("div");
			new SyncStatusPanel(makeActions()).renderHero(
				hero as unknown as HTMLElement,
				{ ...makeStatus(), state },
				"Studio Mac",
			);
			expect(hero.findButton("Sync now")?.disabled, state).toBe(false);
			return hero
				.querySelectorAll("button")
				.filter((button) => button.classList.contains("vw-btn--primary"))
				.map((button) => button.getAttribute("aria-label"));
		};
		expect(primary("paused")).toEqual(["Resume"]);
		expect(primary("settled")).toEqual(["Sync now"]);
		expect(primary("attention")).toEqual(["Sync now"]);
		expect(primary("disconnected")).toEqual(["Reconnect"]);
		expect(primary("revoked")).toEqual(["Reconnect"]);
	});

	it("keeps the scroll position of an open file list after a status refresh", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(
			makeActions({ unsupported: ["media/a.mov", "media/b.mov"] }),
		);
		panel.render(container as unknown as HTMLElement, makeStatus());
		container.findButton("Show unsupported files")?.click();
		/** The list element that the unsupported files button controls now. */
		const list = () =>
			container.querySelector(
				`[id="${container.findButton("Show unsupported files")?.getAttribute("aria-controls")}"]`,
			);
		const before = list();
		if (!before) throw new Error("The file list was not rendered");
		before.scrollTop = 180;
		panel.render(container as unknown as HTMLElement, makeStatus());
		expect(list()).not.toBe(before);
		expect(list()?.scrollTop).toBe(180);
		container.findButton("Show unsupported files")?.click();
		container.findButton("Show unsupported files")?.click();
		panel.render(container as unknown as HTMLElement, makeStatus());
		expect(list()?.scrollTop).toBe(0);
	});

	it("gives the focus back without a page scroll", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions());
		panel.render(container as unknown as HTMLElement, makeStatus());
		container.findButton("Show excluded files")?.focus();
		panel.render(container as unknown as HTMLElement, makeStatus());
		const button = container.findButton("Show excluded files");
		expect(fakeDocument.activeElement).toBe(button);
		expect(button?.focusOptions).toEqual({ preventScroll: true });
	});

	it("translates the failure class, an enrollment rejection and count labels to Spanish", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions(), createPluginText("es"));
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			state: "attention",
			counts: { live: 1, deleted: 1 },
			failure: {
				transportClass: "network",
				code: null,
				retryAfterSeconds: null,
			},
			attention: [
				{
					key: "key-1",
					path: "notas/a.md",
					reason: "Enrollment create rejected (conflict) for notas/a.md",
					informational: false,
					action: "open",
				},
				{
					key: "key-2",
					path: "notas/b.md",
					reason: "Remote apply failed and needs recovery",
					informational: false,
					action: "open",
				},
			],
		});
		expect(container.texts()).toContain(
			"Falló la solicitud de sincronización. Error de red.",
		);
		expect(itemLines(container, "notas/a.md")).toEqual([
			"Se rechazó la creación en la inscripción (conflict) para notas/a.md",
		]);
		expect(itemLines(container, "notas/b.md")).toEqual([
			"Falló la aplicación remota y necesita recuperación",
		]);
		expect(fact(container, "Archivos eliminados en el servidor")).toBe("1");
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			failure: {
				transportClass: "4xx",
				code: "admission_limited",
				retryAfterSeconds: "30",
			},
		});
		expect(container.texts()).toContain(
			"Falló la solicitud de sincronización. 4xx. admission_limited. reintento en 30 s.",
		);
	});
});

/** One capacity line of the panel by its kind, or null when the panel does not show it. */
function capacityLine(
	container: FakeElement,
	kind: "database" | "attachments" | "files",
): FakeElement | null {
	return container.querySelector(`li[data-capacity="${kind}"]`);
}

/**
 * Label, value, bar and state of one capacity line, as the owner sees them. The bar is a
 * `progress` element, so the browser draws the width from its `value` and `max` attributes.
 */
function readCapacityLine(line: FakeElement | null) {
	const bar = line?.querySelector("progress.vw-capacity-bar");
	const mark = line?.querySelector(".vw-capacity-mark");
	return {
		label: line?.querySelector(".vw-capacity-label")?.textContent,
		value: line?.querySelector(".vw-capacity-value")?.textContent,
		bar: bar
			? `${bar.getAttribute("value")} of ${bar.getAttribute("max")}`
			: null,
		barHidden: bar ? bar.getAttribute("aria-hidden") : null,
		mark: mark
			? {
					text: mark.querySelector(".vw-sr")?.textContent,
					icon: mark.querySelector("svg")?.getAttribute("aria-hidden"),
				}
			: null,
		warning: line?.classList.contains("is-warning") ?? false,
		danger: line?.classList.contains("is-danger") ?? false,
		notes: line
			?.querySelectorAll(".vw-capacity-note")
			.map((note) => note.textContent),
	};
}

/** Builds a status with a server summary of the given database limit and file limit. */
function makeCapacityStatus(
	limit: number,
	fileLimit: number,
	capacityWarnings: string[] = [],
): SyncStatusProjection {
	return {
		...makeStatus(),
		state: "settled",
		capacity: {
			used: 1_000_000_000,
			limit,
			attachmentBytes: 34_500_000,
			fileLimit,
		},
		counts: { live: 312, deleted: 3 },
		capacityWarnings,
	};
}

describe("SyncStatusPanel capacity and last sync", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		resetFakeDocument();
	});

	it("renders three capacity lines from a 2 GB server summary", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			makeCapacityStatus(2_000_000_000, 10_000),
		);

		expect(readCapacityLine(capacityLine(container, "database"))).toEqual({
			label: "Notes and history",
			value: "1 GB of 2 GB",
			bar: "1000000000 of 2000000000",
			barHidden: "true",
			mark: null,
			warning: false,
			danger: false,
			notes: [],
		});
		expect(readCapacityLine(capacityLine(container, "attachments"))).toEqual({
			label: "Attachments",
			value: "34.5 MB",
			bar: null,
			barHidden: null,
			mark: null,
			warning: false,
			danger: false,
			notes: [],
		});
		expect(readCapacityLine(capacityLine(container, "files"))).toEqual({
			label: "Files",
			value: "312 of 10,000",
			bar: "312 of 10000",
			barHidden: "true",
			mark: null,
			warning: false,
			danger: false,
			notes: [],
		});
		expect(container.texts()).not.toContain("The server sets these limits.");
		expect(fact(container, "Deleted files on the server")).toBe("3");
		expect(fact(container, "Capacity")).toBeUndefined();
	});

	it("takes each limit from a 9 GB server summary", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			makeCapacityStatus(9_000_000_000, 50_000),
		);

		const database = readCapacityLine(capacityLine(container, "database"));
		expect(database.value).toBe("1 GB of 9 GB");
		expect(database.bar).toBe("1000000000 of 9000000000");
		const files = readCapacityLine(capacityLine(container, "files"));
		expect(files.value).toBe("312 of 50,000");
		expect(files.bar).toBe("312 of 50000");
	});

	it("keeps a bar inside its track for a use above the limit and for zero use", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions());
		panel.render(container as unknown as HTMLElement, {
			...makeCapacityStatus(2_000_000_000, 10_000),
			capacity: {
				used: 2_500_000_000,
				limit: 2_000_000_000,
				attachmentBytes: 0,
				fileLimit: 10_000,
			},
			counts: { live: 0, deleted: 0 },
		});

		const database = readCapacityLine(capacityLine(container, "database"));
		expect(database.bar).toBe("2000000000 of 2000000000");
		expect(database.value).toBe("2.5 GB of 2 GB");
		const files = readCapacityLine(capacityLine(container, "files"));
		expect(files.bar).toBe("0 of 10000");
		expect(files.value).toBe("0 of 10,000");
	});

	it("shows the placeholder and no capacity line without a server summary", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			makeStatus(),
		);

		expect(fact(container, "Capacity")).toBe("Unknown");
		expect(container.querySelectorAll("li[data-capacity]")).toEqual([]);
	});

	it("sets the warning state of a line only from the server attention codes", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const panel = new SyncStatusPanel(makeActions());
		/** Renders one summary with the given codes and reads the three lines. */
		const lines = (codes: string[], used = 1_000_000_000) => {
			panel.render(container as unknown as HTMLElement, {
				...makeCapacityStatus(2_000_000_000, 10_000, codes),
				capacity: {
					used,
					limit: 2_000_000_000,
					attachmentBytes: 34_500_000,
					fileLimit: 10_000,
				},
			});
			return {
				database: readCapacityLine(capacityLine(container, "database")),
				attachments: readCapacityLine(capacityLine(container, "attachments")),
				files: readCapacityLine(capacityLine(container, "files")),
			};
		};

		// A nearly full database without a server code stays in the normal state.
		const quiet = lines([], 1_999_999_999);
		expect(quiet.database.warning).toBe(false);
		expect(quiet.database.danger).toBe(false);

		// The server code sets the state, also for a low use. The banner names the problem,
		// so the line gives only what comes next.
		const high = lines(["storage_high"], 1);
		expect(high.database.warning).toBe(true);
		expect(high.database.notes).toEqual([
			"At the limit, the server accepts only deletions.",
		]);
		expect(high.files.warning).toBe(false);
		expect(high.attachments.warning).toBe(false);

		const reduced = lines(["history_reduced"]);
		expect(reduced.database.warning).toBe(true);
		expect(reduced.database.notes).toEqual([]);

		const blobs = lines(["blob_storage_high"]);
		expect(blobs.attachments.warning).toBe(true);
		expect(blobs.attachments.notes).toEqual([]);
		expect(blobs.database.warning).toBe(false);

		// The server sends one code for a full database and for a full file count, so both
		// limited lines get the mark. The note about the limit shows one time.
		const full = lines(["storage_high", "capacity_exceeded"]);
		expect(full.database.danger).toBe(true);
		expect(full.database.warning).toBe(false);
		expect(full.files.danger).toBe(true);
		expect(full.attachments.danger).toBe(false);
		expect(full.database.notes).toEqual([
			"The server accepts only deletions now.",
		]);
		expect(full.files.notes).toEqual([]);

		const unknown = lines(["future_code"]);
		expect(unknown.database.warning).toBe(false);
		expect(unknown.files.warning).toBe(false);
		expect(unknown.attachments.warning).toBe(false);
	});

	it("marks a warned line with an icon and a text, not with color alone", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		/** Renders one summary with the given codes and reads the mark of each line. */
		const marks = (codes: string[], locale: "en" | "es" = "en") => {
			new SyncStatusPanel(makeActions(), createPluginText(locale)).render(
				container as unknown as HTMLElement,
				makeCapacityStatus(2_000_000_000, 10_000, codes),
			);
			return {
				database: readCapacityLine(capacityLine(container, "database")).mark,
				attachments: readCapacityLine(capacityLine(container, "attachments"))
					.mark,
				files: readCapacityLine(capacityLine(container, "files")).mark,
			};
		};
		const mark = { text: "Warning", icon: "true" };

		expect(marks([])).toEqual({
			database: null,
			attachments: null,
			files: null,
		});
		expect(marks(["future_code"])).toEqual({
			database: null,
			attachments: null,
			files: null,
		});
		expect(marks(["storage_high"])).toEqual({
			database: mark,
			attachments: null,
			files: null,
		});
		expect(marks(["history_reduced"]).database).toEqual(mark);
		// The attachments line has no bar, so the mark is its only sign.
		expect(marks(["blob_storage_high"])).toEqual({
			database: null,
			attachments: mark,
			files: null,
		});
		expect(marks(["capacity_exceeded"])).toEqual({
			database: mark,
			attachments: null,
			files: mark,
		});
		expect(marks(["blob_storage_high"], "es").attachments).toEqual({
			text: "Aviso",
			icon: "true",
		});
		// The mark does not change the name of the line.
		expect(readCapacityLine(capacityLine(container, "attachments")).label).toBe(
			"Adjuntos",
		);
	});

	it("shows the general sentence for an unknown code of a real server summary", async () => {
		vi.stubGlobal("document", fakeDocument);
		const transport = new SyncTransport("https://service.test", {
			requestResponse: async () =>
				makeTransportResponse({
					epoch: "c".repeat(32),
					head_seq: 0,
					counts: { live: 2, deleted: 0 },
					limits: {
						manifest_page: 256,
						feed_page: 1000,
						text_bytes: 1_000_000,
						blob_bytes: 25_000_000,
					},
					capacity: {
						database_bytes: 512,
						database_limit_bytes: 9_000_000_000,
						live_file_limit: 10_000,
						history_pressure_bytes: 0,
						referenced_blob_bytes: 0,
					},
					attention: ["storage_high", "quota_review_2027"],
				}),
		} as unknown as ConstructorParameters<typeof SyncTransport>[1]);
		const summary = await transport.vault();
		expect(summary.attention).toEqual(["storage_high", "quota_review_2027"]);
		const journal = await openJournal();
		const status = projectSyncStatus(
			{
				state: journal.snapshot(),
				session: "connected",
				head: null,
				persisted: true,
				active: false,
				paused: false,
				revoked: false,
			},
			summary,
		);
		const container = new FakeElement("div");
		new SyncStatusPanel(makeActions()).render(
			container as unknown as HTMLElement,
			status,
		);

		expect(
			container
				.querySelectorAll("p.vw-notice--warning")
				.map((notice) => notice.textContent),
		).toEqual([
			"Storage is almost full.",
			"The server reports a capacity warning.",
		]);
		expect(container.textContent).not.toContain("quota_review_2027");
		expect(readCapacityLine(capacityLine(container, "database")).value).toBe(
			"less than 0.1 MB of 9 GB",
		);
	});

	it("shows one plain sentence for each attention code and never the code", () => {
		vi.stubGlobal("document", fakeDocument);
		const sentences: Record<"en" | "es", Record<string, string>> = {
			en: {
				storage_high: "Storage is almost full.",
				capacity_exceeded: "The storage or the file count is at its limit.",
				history_reduced: "The server removed old history to save space.",
				blob_storage_high: "Attachments use a lot of storage.",
				future_code: "The server reports a capacity warning.",
			},
			es: {
				storage_high: "El almacenamiento está casi lleno.",
				capacity_exceeded:
					"El almacenamiento o el número de archivos llegó a su límite.",
				history_reduced:
					"El servidor eliminó historial antiguo para ahorrar espacio.",
				blob_storage_high: "Los adjuntos usan mucho almacenamiento.",
				future_code: "El servidor informa de un aviso de capacidad.",
			},
		};
		for (const locale of ["en", "es"] as const) {
			const container = new FakeElement("div");
			const panel = new SyncStatusPanel(
				makeActions(),
				createPluginText(locale),
			);
			const markText = locale === "en" ? "Warning" : "Aviso";
			/** Visible texts without the short mark of a warned line, which each such line repeats. */
			const sentencesShown = () =>
				container.texts().filter((text) => text !== markText);
			/** Texts of the warning banners of one render with the given codes. */
			const banners = (codes: string[]) => {
				panel.render(
					container as unknown as HTMLElement,
					makeCapacityStatus(2_000_000_000, 10_000, codes),
				);
				return container
					.querySelectorAll("p.vw-notice--warning")
					.map((notice) => notice.textContent);
			};
			for (const [code, sentence] of Object.entries(sentences[locale])) {
				expect(banners([code]), `${locale} ${code}`).toEqual([sentence]);
				const shown = sentencesShown();
				expect(shown.join("\n"), `${locale} ${code}`).not.toContain(code);
				// No sentence shows two times on the screen.
				expect(new Set(shown).size, `${locale} ${code}`).toBe(shown.length);
			}
			// Each known code keeps its own sentence. Unknown codes share one general sentence.
			const all = banners([
				"storage_high",
				"capacity_exceeded",
				"history_reduced",
				"blob_storage_high",
				"future_code",
				"another_future_code",
			]);
			expect(all).toEqual(Object.values(sentences[locale]));
			const shown = sentencesShown();
			expect(new Set(shown).size).toBe(shown.length);
			expect(shown.join("\n")).not.toMatch(/[a-z]+_[a-z]+/);
		}
	});

	it("renders the capacity lines and the times in Spanish", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const now = Date.parse("2026-11-09T12:03:10.000Z");
		new SyncStatusPanel(
			makeActions(),
			createPluginText("es"),
			() => now,
		).render(container as unknown as HTMLElement, {
			...makeCapacityStatus(9_000_000_000, 10_000, ["storage_high"]),
			capacity: {
				used: 12_400_000,
				limit: 9_000_000_000,
				attachmentBytes: 0,
				fileLimit: 10_000,
			},
			lastSuccessAt: "2026-11-09T12:00:00.000Z",
		});

		const database = readCapacityLine(capacityLine(container, "database"));
		expect(database.label).toBe("Notas e historial");
		expect(database.value).toBe("12,4 MB de 9 GB");
		expect(database.bar).toBe("12400000 of 9000000000");
		expect(database.notes).toEqual([
			"En el límite, el servidor solo acepta eliminaciones.",
		]);
		expect(readCapacityLine(capacityLine(container, "attachments")).label).toBe(
			"Adjuntos",
		);
		expect(readCapacityLine(capacityLine(container, "files")).value).toBe(
			"312 de 10.000",
		);
		expect(container.querySelector("time")?.textContent).toBe("hace 3 minutos");
		expect(fact(container, "Última sincronización correcta")).toContain(
			"hace 3 minutos",
		);
	});

	it("shows the last sync as a relative time that follows the clock", () => {
		vi.stubGlobal("document", fakeDocument);
		const container = new FakeElement("div");
		const success = "2026-11-09T12:00:00.000Z";
		const failure = "2026-11-09T11:00:00.000Z";
		const clock = { now: Date.parse("2026-11-09T12:00:20.000Z") };
		const panel = new SyncStatusPanel(
			makeActions(),
			createPluginText("en"),
			() => clock.now,
		);
		panel.render(container as unknown as HTMLElement, {
			...makeStatus(),
			lastSuccessAt: success,
			lastFailureAt: failure,
		});
		/** The two time elements of the panel: last success, then last failure. */
		const times = () => container.querySelectorAll("time");
		// The exact time has the date, the hours and the minutes, without seconds.
		const exact = new Intl.DateTimeFormat("en", {
			dateStyle: "medium",
			timeStyle: "short",
		});
		expect(exact.format(new Date(success))).toMatch(/:00(?!:)/);

		expect(times().map((time) => time.getAttribute("datetime"))).toEqual([
			success,
			failure,
		]);
		expect(times().map((time) => time.textContent)).toEqual([
			"now",
			"1 hour ago",
		]);
		expect(
			container
				.querySelectorAll(".vw-time-exact")
				.map((line) => line.textContent),
		).toEqual([
			exact.format(new Date(success)),
			exact.format(new Date(failure)),
		]);
		expect(fact(container, "Last successful sync")).toContain("now");

		// The clock moves. The same elements get the new text, without a new render.
		const [successTime] = times();
		clock.now = Date.parse("2026-11-09T12:03:05.000Z");
		panel.refreshTimes();
		expect(times()[0]).toBe(successTime);
		expect(times().map((time) => time.textContent)).toEqual([
			"3 minutes ago",
			"1 hour ago",
		]);
		clock.now = Date.parse("2026-11-09T14:30:00.000Z");
		panel.refreshTimes();
		expect(times().map((time) => time.textContent)).toEqual([
			"2 hours ago",
			"3 hours ago",
		]);
		clock.now = Date.parse("2026-11-12T12:00:00.000Z");
		panel.refreshTimes();
		expect(times()[0]?.textContent).toBe("3 days ago");

		// A device clock behind the sync time never shows a future time.
		clock.now = Date.parse("2026-11-09T11:59:00.000Z");
		panel.refreshTimes();
		expect(times()[0]?.textContent).toBe("now");
	});
});
