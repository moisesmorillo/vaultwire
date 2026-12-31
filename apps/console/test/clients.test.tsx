import { client, clients, grants, NOW } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	cellText,
	click,
	mainText,
	mount,
	nameOf,
	rowOf,
	settle,
	textOf,
	type,
} from "@console/test-fixtures/mount";
import {
	type FakeServer,
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
	// The ages of the client facts count from the instant of the synthetic data.
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Texts of the cells of each table row of `within`, as a wide window shows them. */
function rows(within: ParentNode = document): string[][] {
	return allByRole("row", undefined, within).map((row) =>
		Array.from(row.children, (cell) => cellText(cell)),
	);
}

/** Names of the open dialogs, in document order. The details window is the first one. */
function dialogs(): string[] {
	return allByRole("dialog").map(nameOf);
}

/** A server with one revoked client that the owner can remove. */
function removable(): FakeServer {
	const server = fakeServer();
	const revoked = client({
		client_id: "client-old",
		name: "Old phone",
		active_grant_count: 0,
	});
	server.onRead("/clients", {
		clients: [revoked, ...clients().clients],
		next_cursor: null,
	});
	server.onRead("/clients/client-old/grants", {
		client: revoked,
		grants: [],
		next_cursor: null,
	});
	return server;
}

describe("clients screen", () => {
	it("lists the clients with their kind, active grants and state", async () => {
		await mount("/owner/clients");
		expect(byRole("heading", "Connected clients").tagName).toBe("H1");
		expect(mainText()).toContain(
			"Manage registered clients and retained grant history.",
		);
		expect(rows()).toEqual([
			["Studio laptop client-laptop", "Device", "1", "Active"],
			["Reading tablet client-tablet", "Device", "1", "Active"],
			// A client without a name shows its id as the name, one time.
			["client-phone", "Device", "0", "Revoked"],
			[
				"Research agent with a long descriptive name client-agent",
				"Agent",
				"2",
				"Active",
			],
			["Notes app client-app", "App", "0", "No grants"],
		]);
		expect(mainText()).toContain(
			"The counts include old grants that the history keeps. An active grant is a permission that you did not revoke. It does not show that the client is connected now.",
		);
	});

	it("shows the totals of the client page and says one time that they cover this page", async () => {
		await mount("/owner/clients");
		const totals = document.querySelector(
			'dl[aria-label="Totals of this page"]',
		);
		const facts = Array.from(totals?.children ?? [], (fact) => [
			fact.querySelector("dt")?.firstChild?.textContent,
			fact.querySelector(".vw-metric-value")?.textContent,
		]);
		expect(facts).toEqual([
			["Active grants", "4"],
			["Revoked grants", "3"],
			["Cleanup pending", "1"],
		]);
		expect(mainText().match(/Totals of this page/g)).toHaveLength(1);
		expect(mainText()).not.toMatch(/listed/i);
	});

	it("shows a kind that the server does not know as unknown", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [client({ kind: null })],
			next_cursor: null,
		});
		await mount("/owner/clients", { server });
		expect(rows()[0]?.[1]).toBe("Unknown");
	});

	it("says when no client is connected", async () => {
		const server = fakeServer();
		server.onRead("/clients", { clients: [], next_cursor: null });
		await mount("/owner/clients", { server });
		expect(mainText()).toContain("No connected clients.");
		expect(allByRole("row")).toHaveLength(0);
	});

	it("opens the next client page with the cursor of the server", async () => {
		const server = fakeServer();
		server.onRead("/clients", { ...clients(), next_cursor: "v1:50" });
		server.onRead("/clients?limit=50&cursor=v1%3A50", {
			clients: [client({ client_id: "client-late", name: "Late client" })],
			next_cursor: null,
			previous_cursor: "v1:0",
		});
		await mount("/owner/clients", { server });
		await click(byRole("link", "Next"));
		expect(location.pathname + location.search).toBe(
			"/owner/clients?cursor=v1%3A50",
		);
		expect(rows().map((row) => row[0])).toEqual(["Late client client-late"]);
		// The last page has no next page. The control stays, and it is blocked.
		expect(allByRole("link", "Next")).toHaveLength(0);
		expect(blocked(byRole("button", "Next"))).toBe(true);
		await click(byRole("link", "Previous"));
		expect(location.pathname + location.search).toBe("/owner/clients");
		expect(rows()).toHaveLength(5);
	});

	it("opens the details of a client in a window above the list, with its facts and grants", async () => {
		const { server } = await mount("/owner/clients");
		await click(byRole("link", "Studio laptop"));
		expect(location.pathname).toBe("/owner/clients/client-laptop/grants");
		expect(server.reads).toContain("/clients/client-laptop/grants");
		const panel = byRole("dialog", "Studio laptop");
		const facts = nameOf(panel.querySelector("dl") as Element);
		expect(facts).toBe(
			"Client id client-laptop Kind Device Active grants 1 Cleanup pending 0 Registered yesterday · 2026-01-14 12:00 UTC Last seen 1 minute ago · 2026-01-15 11:59 UTC",
		);
		expect(byRole("heading", "Client grants", panel)).toBeTruthy();
		expect(rows(panel)).toEqual([
			["grant-live", "2026-01-15 10:00 UTC", "Not pending", "Active"],
			["grant-old", "2026-01-14 12:00 UTC", "Pending", "Revoked"],
		]);
		expect(byRole("link", "Studio laptop").getAttribute("aria-current")).toBe(
			"true",
		);
		// The page keeps one main heading.
		expect(document.querySelectorAll("h1")).toHaveLength(1);
	});

	it("shows a revoked grant without pending cleanup as complete, and an empty grant list", async () => {
		const server = fakeServer();
		server.onRead("/clients/client-app/grants", {
			...grants("client-app"),
			grants: [
				{
					grant_id: "grant-done",
					created_at: 0,
					revoked: true,
					cleanup_pending: false,
				},
			],
		});
		await mount("/owner/clients/client-app/grants", { server });
		expect(rows(byRole("dialog"))).toEqual([
			["grant-done", "1970-01-01 00:00 UTC", "Complete", "Revoked"],
		]);
		server.onRead("/clients/client-app/grants", {
			...grants("client-app"),
			grants: [],
		});
		await mount("/owner/clients/client-app/grants", { server });
		expect(byRole("dialog").textContent).toContain("No grants.");
	});

	it("shows a client that the list does not have as unknown, with its grants and no counts", async () => {
		await mount("/owner/clients/client-gone/grants");
		const panel = byRole("dialog", "Unknown client");
		expect(nameOf(panel.querySelector("dl") as Element)).toBe(
			"Client id client-gone Kind Unknown Active grants Unknown Cleanup pending Unknown",
		);
		expect(allByRole("row", undefined, panel)).toHaveLength(2);
		expect(allByRole("button", "Remove", panel)).toHaveLength(0);
	});

	it("opens the next grant page with the cursor of the server", async () => {
		const server = fakeServer();
		server.onRead("/clients/client-laptop/grants", {
			...grants(),
			next_cursor: "g2",
		});
		server.onRead("/clients/client-laptop/grants?cursor=g2", {
			...grants(),
			grants: [],
		});
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("link", "Next page", byRole("dialog")));
		expect(location.search).toBe("?cursor=g2");
		expect(byRole("dialog").textContent).toContain("No grants.");
	});

	it("renames a client and shows the new data", async () => {
		const { server } = await mount("/owner/clients/client-laptop/grants");
		const panel = byRole("dialog");
		await click(byRole("button", "Rename", panel));
		const field = byRole("textbox", "Name", panel) as HTMLInputElement;
		expect(field.value).toBe("Studio laptop");
		expect(field.maxLength).toBe(80);
		const readsBefore = server.reads.length;
		await type(field, "  Desk laptop ");
		await click(byRole("button", "Save name", panel));
		expect(server.changes).toEqual([
			{ path: "/clients/client-laptop/rename", body: { name: "Desk laptop" } },
		]);
		expect(server.reads.length).toBeGreaterThan(readsBefore);
		expect(byRole("status", "The client has a new name.", panel)).toBeTruthy();
		expect(allByRole("textbox", "Name")).toHaveLength(0);
	});

	it("keeps the rename form and says why the server refused the name", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/rename", () =>
			refused("invalid_client_name", 400),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Rename"));
		await click(byRole("button", "Save name"));
		expect(byRole("alert").textContent).toBe(
			"Write a name of 1 to 80 characters.",
		);
		expect(byRole("textbox", "Name")).toBeTruthy();
		await click(byRole("button", "Cancel"));
		expect(allByRole("alert")).toHaveLength(0);
	});

	it("says when the renamed client no longer exists", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/rename", () =>
			refused("client_not_found", 404),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Rename"));
		await click(byRole("button", "Save name"));
		expect(byRole("alert").textContent).toBe("The client no longer exists.");
	});

	it("asks before it revokes a client, and sends nothing on cancel", async () => {
		const { server } = await mount("/owner/clients/client-laptop/grants");
		const opener = byRole("button", "Revoke");
		opener.focus();
		await click(opener);
		const dialog = byRole("dialog", "Revoke Studio laptop?");
		expect(dialog.textContent).toContain(
			"Every grant of this client stops now. The client must ask for access again.",
		);
		await click(byRole("button", "Cancel", dialog));
		// The details window stays, and the confirmation leaves.
		expect(dialogs()).toEqual(["Studio laptop"]);
		expect(server.changes).toEqual([]);
		expect(document.activeElement).toBe(opener);
	});

	it("revokes a client after the confirmation", async () => {
		const { server } = await mount("/owner/clients/client-laptop/grants");
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		expect(server.changes).toEqual([
			{ path: "/clients/client-laptop/revoke", body: { generation: 1 } },
		]);
		expect(dialogs()).toEqual(["Studio laptop"]);
		expect(byRole("status", "The client is revoked.")).toBeTruthy();
	});

	it("offers Revoke for a revoked client too, because it runs the pending cleanup again", async () => {
		await mount("/owner/clients/client-phone/grants");
		const panel = byRole("dialog");
		expect(panel.textContent).toContain(
			"Provider cleanup is pending. Select Revoke to run the cleanup again.",
		);
		expect(byRole("button", "Revoke", panel)).toBeTruthy();
	});

	it("keeps the dialog and says when OAuth cleanup is unavailable", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/revoke", () =>
			refused("oauth_cleanup_unavailable", 503),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		const dialog = byRole("dialog", "Revoke Studio laptop?");
		expect(byRole("alert", undefined, dialog).textContent).toBe(
			"OAuth cleanup is unavailable. The client was not revoked.",
		);
	});

	it("offers Remove only for a registered client without active grants", async () => {
		await mount("/owner/clients/client-laptop/grants");
		expect(allByRole("button", "Remove")).toHaveLength(0);
		// Generation 0 marks a client that has no registration to remove.
		await mount("/owner/clients/client-app/grants");
		expect(allByRole("button", "Remove")).toHaveLength(0);
	});

	it("blocks Remove while provider cleanup is pending and says why", async () => {
		await mount("/owner/clients/client-phone/grants");
		const remove = byRole("button", "Remove") as HTMLButtonElement;
		expect(blocked(remove)).toBe(true);
		const reason = document.getElementById(
			remove.getAttribute("aria-describedby") ?? "",
		);
		expect(reason?.textContent).toBe(
			"Complete provider cleanup before removal.",
		);
	});

	it("removes a client after the confirmation and returns to the list", async () => {
		const server = fakeServer();
		const revoked = client({
			client_id: "client-old",
			name: "Old phone",
			active_grant_count: 0,
		});
		server.onRead("/clients", { clients: [revoked], next_cursor: null });
		server.onRead("/clients/client-old/grants", {
			client: revoked,
			grants: [],
			next_cursor: null,
		});
		await mount("/owner/clients/client-old/grants", { server });
		await click(byRole("button", "Remove"));
		const dialog = byRole("dialog", "Remove Old phone?");
		expect(dialog.textContent).toContain(
			"The client leaves this list. Vault content and the denial of its grants stay.",
		);
		await click(byRole("button", "Confirm: remove", dialog));
		expect(server.changes).toEqual([
			{ path: "/clients/client-old/remove", body: { generation: 1 } },
		]);
		expect(location.pathname).toBe("/owner/clients");
		expect(byRole("status").textContent).toBe("The client is removed.");
	});

	it("says when the server refuses the removal", async () => {
		const server = fakeServer();
		const revoked = client({ client_id: "client-old", active_grant_count: 0 });
		server.onRead("/clients/client-old/grants", {
			client: revoked,
			grants: [],
			next_cursor: null,
		});
		server.onChange("/clients/client-old/remove", () =>
			refused("client_removal_blocked", 409),
		);
		await mount("/owner/clients/client-old/grants", { server });
		await click(byRole("button", "Remove"));
		await click(byRole("button", "Confirm: remove"));
		expect(byRole("alert").textContent).toBe(
			"Client removal needs revocation and complete provider cleanup.",
		);
		expect(location.pathname).toBe("/owner/clients/client-old/grants");
	});

	it("shows a running change, and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/clients/client-laptop/revoke", held.answer);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		const confirm = byRole("button", "Confirm: revoke") as HTMLButtonElement;
		await click(confirm);
		expect(blocked(confirm)).toBe(true);
		expect(confirm.textContent).toBe("Working…");
		await click(confirm);
		expect(server.changes).toHaveLength(1);
		held.open({ ok: true });
		await settle();
		expect(dialogs()).toEqual(["Studio laptop"]);
	});

	it("says that the result is unknown when no answer arrived, and reads the client again", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/revoke", () =>
			failed({ kind: "offline" }),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		const reads = server.reads.length;
		await click(byRole("button", "Confirm: revoke"));
		const alert = byRole(
			"alert",
			undefined,
			byRole("dialog", "Revoke Studio laptop?"),
		).textContent;
		expect(alert).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
		expect(alert).not.toContain("Nothing changed");
		// The grant facts behind the dialog are newer than the change.
		expect(server.reads.slice(reads).sort()).toEqual([
			"/clients/client-laptop/grants",
			"/clients?limit=50",
		]);
	});

	it("says that nothing changed when the change did not leave the browser", async () => {
		const server = fakeServer();
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		server.failAll({ kind: "offline" });
		await click(byRole("button", "Confirm: revoke"));
		expect(
			byRole("alert", undefined, byRole("dialog", "Revoke Studio laptop?"))
				.textContent,
		).toBe("You are offline. Nothing changed. Try again.");
	});

	it("offers a new sign-in when the session ended before a change", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/revoke", () =>
			failed({ kind: "session" }),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		const alert = byRole("alert");
		expect(alert.textContent).toContain("Your session ended.");
		expect(byRole("button", "Reload and sign in", alert)).toBeTruthy();
	});

	it("shows the server text for a refusal that the catalog does not know", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/revoke", () =>
			refused("brand_new_code", 409, { message: "A new server rule." }),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		expect(byRole("alert").textContent).toBe("A new server rule.");
	});

	it("shows the details as a full-screen window on a phone and returns the focus to the same row", async () => {
		await mount("/owner/clients", { width: 390 });
		expect(allByRole("dialog")).toHaveLength(0);
		await click(byRole("link", "Reading tablet"));
		const dialog = byRole("dialog", "Reading tablet");
		expect(dialog.textContent).toContain("client-tablet");
		expect(byRole("button", "Revoke", dialog)).toBeTruthy();
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/clients");
		expect(document.activeElement).toBe(rowOf("client-tablet"));
	});

	it.each([390, 768, 834, 1024, 1050, 1051, 1280, 1440, 1920])(
		"shows the details in a modal window at %i pixels, and never beside the list",
		async (width) => {
			await mount("/owner/clients/client-tablet/grants", { width });
			const dialog = byRole("dialog", "Reading tablet") as HTMLDialogElement;
			expect(dialog.open).toBe(true);
			expect(dialog.classList.contains("vw-dialog--detail")).toBe(true);
			expect(byRole("button", "Revoke", dialog)).toBeTruthy();
			expect(document.querySelectorAll("aside.vw-inspector")).toHaveLength(0);
			// The list stays behind the dialog.
			expect(byRole("link", "Notes app")).toBeTruthy();
		},
	);

	it("shows the status of a change inside the open dialog on a phone", async () => {
		await mount("/owner/clients/client-laptop/grants", { width: 390 });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		// The details dialog is modal, so a message behind it is not visible.
		const dialog = byRole("dialog", "Studio laptop");
		const status = byRole("status", "The client is revoked.", dialog);
		expect(dialog.contains(status)).toBe(true);
		expect(allByRole("status", "The client is revoked.")).toHaveLength(1);
	});

	it("does not leave another screen when a removal ends late, and names the client", async () => {
		const server = removable();
		const held = gate();
		server.onChange("/clients/client-old/remove", held.answer);
		await mount("/owner/clients/client-old/grants", { server });
		await click(byRole("button", "Remove"));
		await click(byRole("button", "Confirm: remove"));
		// The owner does not wait for the answer.
		await click(byRole("link", "Backups"));
		expect(location.pathname).toBe("/owner/exports");
		held.open({ ok: true });
		await settle();
		expect(location.pathname).toBe("/owner/exports");
		expect(byRole("heading", "Packed baseline exports")).toBeTruthy();
		expect(byRole("status", /Old phone/).textContent).toBe(
			"Old phone: The client is removed.",
		);
	});

	it("does not close another client when a removal ends late", async () => {
		const server = removable();
		const held = gate();
		server.onChange("/clients/client-old/remove", held.answer);
		await mount("/owner/clients/client-old/grants", { server });
		await click(byRole("button", "Remove"));
		await click(byRole("button", "Confirm: remove"));
		await click(byRole("link", "Reading tablet"));
		held.open({ ok: true });
		await settle();
		expect(location.pathname).toBe("/owner/clients/client-tablet/grants");
		expect(byRole("dialog", "Reading tablet")).toBeTruthy();
	});

	it("does not show a late failure of one client under another client", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/clients/client-laptop/revoke", held.answer);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		await click(byRole("link", "Reading tablet"));
		held.open(refused("oauth_cleanup_unavailable", 409));
		await settle();
		const details = byRole("dialog", "Reading tablet");
		expect(allByRole("alert", undefined, details)).toHaveLength(0);
		expect(allByRole("alert")).toHaveLength(0);
		expect(byRole("status", /Studio laptop/).textContent).toBe(
			"Studio laptop: the change failed. OAuth cleanup is unavailable. The client was not revoked.",
		);
		// The owner returns to the first client: the failure belongs there.
		await click(byRole("link", "Studio laptop"));
		expect(
			allByRole("alert", undefined, byRole("dialog", "Studio laptop")),
		).toHaveLength(1);
	});

	it("ends an open removal when a poll shows that the client has grants again", async () => {
		const server = removable();
		const { poll } = await mount("/owner/clients/client-old/grants", {
			server,
			pollInterval: 40,
		});
		await click(byRole("button", "Remove"));
		expect(byRole("button", "Confirm: remove")).toBeTruthy();
		const active = client({
			client_id: "client-old",
			name: "Old phone",
			active_grant_count: 1,
		});
		server.onRead("/clients", { clients: [active], next_cursor: null });
		server.onRead("/clients/client-old/grants", {
			client: active,
			grants: [],
			next_cursor: null,
		});
		await poll();
		expect(allByRole("button", "Confirm: remove")).toHaveLength(0);
		expect(textOf(byRole("dialog", "Remove Old phone?"))).toContain(
			"The grants of this client changed after this confirmation opened.",
		);
		expect(server.changes).toEqual([]);
	});

	it("ends an open removal when the same client id comes back with another name and generation", async () => {
		const server = removable();
		const { poll } = await mount("/owner/clients/client-old/grants", {
			server,
			pollInterval: 40,
		});
		await click(byRole("button", "Remove"));
		expect(byRole("dialog", "Remove Old phone?")).toBeTruthy();
		// The owner removed the client in another tab, and a new client registered with its id.
		const again = client({
			client_id: "client-old",
			name: "New phone",
			generation: 2,
			active_grant_count: 0,
		});
		server.onRead("/clients", { clients: [again], next_cursor: null });
		server.onRead("/clients/client-old/grants", {
			client: again,
			grants: [],
			next_cursor: null,
		});
		await poll();
		// The dialog keeps the name that the owner decided about, and it has no confirm button.
		const dialog = byRole("dialog", "Remove Old phone?");
		expect(allByRole("dialog", "Remove New phone?")).toHaveLength(0);
		expect(allByRole("button", "Confirm: remove")).toHaveLength(0);
		expect(textOf(dialog)).toContain(
			"This client changed after you opened this dialog. Close the dialog and review the client.",
		);
		expect(server.changes).toEqual([]);
	});

	it.each([
		["another name", { name: "Renamed laptop" }],
		["another generation", { generation: 2 }],
	])(
		"ends an open revocation when a poll shows %s for the client",
		async (_label, change) => {
			const server = fakeServer();
			const { poll } = await mount("/owner/clients/client-laptop/grants", {
				server,
				pollInterval: 40,
			});
			await click(byRole("button", "Revoke"));
			expect(byRole("dialog", "Revoke Studio laptop?")).toBeTruthy();
			const next = client(change);
			server.onRead("/clients", { clients: [next], next_cursor: null });
			server.onRead("/clients/client-laptop/grants", {
				client: next,
				grants: [],
				next_cursor: null,
			});
			await poll();
			expect(byRole("dialog", "Revoke Studio laptop?")).toBeTruthy();
			expect(allByRole("button", "Confirm: revoke")).toHaveLength(0);
			expect(server.changes).toEqual([]);
		},
	);

	it("keeps an open revocation while a poll shows the same client facts", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/clients/client-laptop/grants", {
			server,
			pollInterval: 40,
		});
		await click(byRole("button", "Revoke"));
		await poll();
		await click(byRole("button", "Confirm: revoke"));
		expect(server.changes).toEqual([
			{ path: "/clients/client-laptop/revoke", body: { generation: 1 } },
		]);
	});

	it("sends nothing when the newest data, not yet on the screen, shows another generation", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/clients/client-laptop/grants", {
			server,
			pollInterval: 40,
		});
		await click(byRole("button", "Revoke"));
		const confirm = byRole("button", "Confirm: revoke");
		const next = client({ generation: 2 });
		server.onRead("/clients", { clients: [next], next_cursor: null });
		server.onRead("/clients/client-laptop/grants", {
			client: next,
			grants: [],
			next_cursor: null,
		});
		await poll();
		// A click on the button of the old render arrives after the new data.
		confirm.click();
		await settle();
		expect(server.changes).toEqual([]);
	});

	it.each([
		[
			"client_changed",
			412,
			"The client changed after you read it. Nothing changed. Review the client and decide again.",
		],
		["client_not_found", 404, "The client no longer exists."],
	])(
		"ends the confirmation and reads the client again when the server answers %s",
		async (code, status, text) => {
			const server = fakeServer();
			server.onChange("/clients/client-laptop/revoke", () =>
				refused(code, status),
			);
			await mount("/owner/clients/client-laptop/grants", { server });
			await click(byRole("button", "Revoke"));
			const reads = server.reads.length;
			await click(byRole("button", "Confirm: revoke"));
			// The decision has no object now, so no confirm button stays.
			expect(dialogs()).toEqual(["Studio laptop"]);
			expect(allByRole("button", "Confirm: revoke")).toHaveLength(0);
			expect(byRole("alert").textContent).toBe(text);
			expect(server.changes).toHaveLength(1);
			expect(server.reads.slice(reads).sort()).toEqual([
				"/clients/client-laptop/grants",
				"/clients?limit=50",
			]);
		},
	);

	it("ends the rename form and reads the client again when the client no longer exists", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/rename", () =>
			refused("client_not_found", 404),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Rename"));
		const reads = server.reads.length;
		await click(byRole("button", "Save name"));
		expect(allByRole("textbox", "Name")).toHaveLength(0);
		expect(byRole("alert").textContent).toBe("The client no longer exists.");
		expect(server.reads.length).toBeGreaterThan(reads);
	});

	it("says which other client has a change that runs, while it blocks the actions", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/clients/client-laptop/revoke", held.answer);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		await click(byRole("link", "Reading tablet"));
		const details = byRole("dialog", "Reading tablet");
		expect(blocked(byRole("button", "Rename", details))).toBe(true);
		expect(blocked(byRole("button", "Revoke", details))).toBe(true);
		const notice = byRole("status", /Studio laptop/, details);
		expect(notice.textContent).toBe(
			"A change of Studio laptop runs now. You can change this client when it ends.",
		);
		expect(
			byRole("button", "Rename", details).getAttribute("aria-describedby"),
		).toBe(notice.id);
		held.open({ ok: true });
		await settle();
		expect(allByRole("status", /runs now/)).toHaveLength(0);
		expect(blocked(byRole("button", "Rename", details))).toBe(false);
	});

	it("says which other client has a change with an unknown result", async () => {
		const server = fakeServer();
		const held = gate();
		const read = gate();
		server.onChange("/clients/client-laptop/revoke", held.answer);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		await click(byRole("link", "Reading tablet"));
		// No read ends, so no data proves what the change did.
		server.onRead("/clients", read.answer);
		held.open(failed({ kind: "offline" }));
		await settle();
		const details = byRole("dialog", "Reading tablet");
		expect(blocked(byRole("button", "Rename", details))).toBe(true);
		// The window also shows the status message of the console, which names the failure.
		expect(byRole("status", /is not known yet/, details).textContent).toBe(
			"The result of a change of Studio laptop is not known yet. The console reads the data again. You can change this client after that.",
		);
		read.open(clients());
		await settle();
	});

	it("does not offer a revocation of a client that the server does not list", async () => {
		const server = fakeServer();
		server.onRead("/clients/client-gone/grants", {
			client: null,
			grants: [],
			next_cursor: null,
		});
		await mount("/owner/clients/client-gone/grants", { server });
		// No generation was read, so no revocation can name one.
		expect(blocked(byRole("button", "Revoke"))).toBe(true);
	});

	it("does not send a removal again, or say that a revoke is missing, after a refused state", async () => {
		const server = removable();
		// The removal ran. The browser sent the request again, and the server refused its state.
		server.onChange("/clients/client-old/remove", () =>
			refused("csrf_rejected", 403),
		);
		await mount("/owner/clients/client-old/grants", { server });
		await click(byRole("button", "Remove"));
		const reads = server.reads.length;
		await click(byRole("button", "Confirm: remove"));
		expect(server.changes).toHaveLength(1);
		const alert = byRole(
			"alert",
			undefined,
			byRole("dialog", "Remove Old phone?"),
		).textContent;
		expect(alert).toContain("The change is possibly complete.");
		expect(alert).not.toContain("Nothing changed");
		expect(alert).not.toContain("revocation");
		expect(server.reads.length).toBeGreaterThan(reads);
	});

	it("keeps the focus in the dialog after a refused revocation", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/revoke", () =>
			refused("oauth_cleanup_unavailable", 409),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		const confirm = byRole("button", "Confirm: revoke");
		confirm.focus();
		await click(confirm);
		expect(document.activeElement).toBe(byRole("button", "Confirm: revoke"));
		expect(document.activeElement).not.toBe(document.body);
	});

	it("does not open the details again on Back after the owner closed them", async () => {
		await mount("/owner/clients");
		const push = vi.spyOn(history, "pushState");
		// The test browser does not keep the entries as a real browser does, so the test does Back.
		const back = vi.spyOn(history, "back").mockImplementation(() => {
			history.replaceState(null, "", "/owner/clients");
			dispatchEvent(new PopStateEvent("popstate"));
		});
		await click(byRole("link", "Reading tablet"));
		expect(location.pathname).toBe("/owner/clients/client-tablet/grants");
		expect(history.state).toEqual({ opened: true });
		// A second client replaces the open details: the list stays one step back.
		await click(byRole("link", "Studio laptop"));
		expect(location.pathname).toBe("/owner/clients/client-laptop/grants");
		expect(history.state).toEqual({ opened: true });
		expect(push).toHaveBeenCalledTimes(1);
		await click(byRole("button", "Close", byRole("dialog", "Studio laptop")));
		// The close goes back to the list entry. It adds no entry that Back opens again.
		expect(back).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledTimes(1);
		expect(location.pathname).toBe("/owner/clients");
		expect(allByRole("dialog", /./)).toHaveLength(0);
	});

	it("replaces the entry of details that opened from a direct URL", async () => {
		await mount("/owner/clients/client-tablet/grants");
		const push = vi.spyOn(history, "pushState");
		const back = vi.spyOn(history, "back");
		await click(byRole("button", "Close", byRole("dialog", "Reading tablet")));
		// No list entry is behind these details, so Back must leave the console as before.
		expect(location.pathname).toBe("/owner/clients");
		expect(back).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();
	});

	it("closes second details after a direct URL without a step back in the history", async () => {
		await mount("/owner/clients/client-tablet/grants");
		const back = vi.spyOn(history, "back");
		// The second details replace the first ones. No list entry is behind them.
		await click(byRole("link", "Studio laptop"));
		expect(location.pathname).toBe("/owner/clients/client-laptop/grants");
		expect(history.state).toBeNull();
		await click(byRole("button", "Close", byRole("dialog", "Studio laptop")));
		expect(location.pathname).toBe("/owner/clients");
		expect(back).not.toHaveBeenCalled();
		expect(allByRole("dialog", /./)).toHaveLength(0);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		const server = fakeServer();
		server.onChange("/clients/client-laptop/rename", () =>
			refused("invalid_client_name", 400),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		expect(byRole("heading", "Clientes conectados")).toBeTruthy();
		expect(rows()[4]).toEqual([
			"Notes app client-app",
			"Aplicación",
			"0",
			"Sin concesiones",
		]);
		await click(byRole("button", "Cambiar nombre"));
		await click(byRole("button", "Guardar nombre"));
		expect(byRole("alert").textContent).toBe(
			"Escribe un nombre de 1 a 80 caracteres.",
		);
	});
});
