import { client, clients, grants } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	settle,
	type,
} from "@console/test-fixtures/mount";
import {
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Texts of the cells of each client row. */
function rows(): string[][] {
	return allByRole("row").map((row) =>
		Array.from(row.children, (cell) => nameOf(cell)),
	);
}

describe("clients screen", () => {
	it("lists the clients with their kind, active grants and state", async () => {
		await mount("/owner/clients");
		expect(byRole("heading", "Connected clients").tagName).toBe("H1");
		expect(mainText()).toContain(
			"Manage registered clients and retained grant history.",
		);
		expect(rows()).toEqual([
			["Studio laptop client-laptop", "device", "1", "Active"],
			["Reading tablet client-tablet", "device", "1", "Active"],
			// A client without a name shows its id as the name.
			["client-phone client-phone", "device", "0", "Revoked"],
			[
				"Research agent with a long descriptive name client-agent",
				"agent",
				"2",
				"Active",
			],
			["Notes app client-app", "app", "0", "No grants"],
		]);
		expect(mainText()).toContain(
			"Grant counts show retained grant history. Active registry grants do not prove that provider tokens are current or unexpired.",
		);
	});

	it("shows the totals of the listed page and says that they cover that page only", async () => {
		await mount("/owner/clients");
		const totals = document.querySelector(
			'dl[aria-label="Listed-page registry totals"]',
		);
		const facts = Array.from(totals?.children ?? [], (fact) => nameOf(fact));
		expect(facts).toEqual([
			"Active grants on listed page 4 Listed client page only.",
			"Revoked grants on listed page 3 Listed client page only.",
			"Cleanup pending on listed page 1 Listed client page only.",
		]);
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
		server.onRead("/clients", { ...clients(), next_cursor: "v1:32" });
		server.onRead("/clients?cursor=v1%3A32", {
			clients: [client({ client_id: "client-late", name: "Late client" })],
			next_cursor: null,
		});
		await mount("/owner/clients", { server });
		await click(byRole("link", "Next page"));
		expect(location.pathname + location.search).toBe(
			"/owner/clients?cursor=v1%3A32",
		);
		expect(rows().map((row) => row[0])).toEqual(["Late client client-late"]);
		expect(allByRole("link", "Next page")).toHaveLength(0);
		await click(byRole("link", "First page"));
		expect(location.pathname + location.search).toBe("/owner/clients");
		expect(rows()).toHaveLength(5);
	});

	it("opens the details of a client beside the list, with its facts and grants", async () => {
		const { server } = await mount("/owner/clients");
		await click(byRole("link", "Studio laptop"));
		expect(location.pathname).toBe("/owner/clients/client-laptop/grants");
		expect(server.reads).toContain("/clients/client-laptop/grants");
		const panel = byRole("complementary", "Studio laptop");
		const facts = nameOf(panel.querySelector("dl") as Element);
		expect(facts).toBe(
			"Client id client-laptop Kind device Active grants 1 Cleanup pending 0 Registered 2026-01-14 12:00 UTC Last seen 2026-01-15 11:59 UTC",
		);
		expect(byRole("heading", "Client grants", panel)).toBeTruthy();
		expect(
			allByRole("row", undefined, panel).map((row) =>
				Array.from(row.children, (cell) => nameOf(cell)),
			),
		).toEqual([
			["grant-live", "2026-01-15 10:00 UTC", "Active", "Not pending"],
			["grant-old", "2026-01-14 12:00 UTC", "Revoked", "Pending"],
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
		expect(
			nameOf(
				allByRole("row", undefined, byRole("complementary"))[0] as Element,
			),
		).toContain("Revoked Complete");
		server.onRead("/clients/client-app/grants", {
			...grants("client-app"),
			grants: [],
		});
		await mount("/owner/clients/client-app/grants", { server });
		expect(byRole("complementary").textContent).toContain("No grants.");
	});

	it("shows a client that the list does not have as unknown, with its grants and no counts", async () => {
		await mount("/owner/clients/client-gone/grants");
		const panel = byRole("complementary", "Unknown client");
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
		await click(byRole("link", "Next page", byRole("complementary")));
		expect(location.search).toBe("?cursor=g2");
		expect(byRole("complementary").textContent).toContain("No grants.");
	});

	it("renames a client and shows the new data", async () => {
		const { server } = await mount("/owner/clients/client-laptop/grants");
		const panel = byRole("complementary");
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
		expect(byRole("status").textContent).toBe("The client has a new name.");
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
		expect(allByRole("dialog")).toHaveLength(0);
		expect(server.changes).toEqual([]);
		expect(document.activeElement).toBe(opener);
	});

	it("revokes a client after the confirmation", async () => {
		const { server } = await mount("/owner/clients/client-laptop/grants");
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		expect(server.changes).toEqual([
			{ path: "/clients/client-laptop/revoke", body: {} },
		]);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(byRole("status").textContent).toBe("The client is revoked.");
	});

	it("offers Revoke for a revoked client too, because it runs the pending cleanup again", async () => {
		await mount("/owner/clients/client-phone/grants");
		const panel = byRole("complementary");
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
		const dialog = byRole("dialog");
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
		expect(remove.disabled).toBe(true);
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
			{ path: "/clients/client-old/remove", body: {} },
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
		expect(confirm.disabled).toBe(true);
		expect(confirm.textContent).toBe("Working…");
		confirm.disabled = false;
		await click(confirm);
		expect(server.changes).toHaveLength(1);
		held.open({ ok: true });
		await settle();
		expect(allByRole("dialog")).toHaveLength(0);
	});

	it("says that nothing changed when the change did not reach the server", async () => {
		const server = fakeServer();
		server.onChange("/clients/client-laptop/revoke", () =>
			failed({ kind: "offline" }),
		);
		await mount("/owner/clients/client-laptop/grants", { server });
		await click(byRole("button", "Revoke"));
		await click(byRole("button", "Confirm: revoke"));
		expect(byRole("alert").textContent).toBe(
			"You are offline. Nothing changed. Try again.",
		);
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

	it("shows the details as a dialog on a phone and returns the focus to the same row", async () => {
		await mount("/owner/clients", { width: 390 });
		expect(allByRole("complementary", /./)).toHaveLength(0);
		const row = byRole("link", "Reading tablet");
		await click(row);
		const dialog = byRole("dialog", "Reading tablet");
		expect(dialog.textContent).toContain("client-tablet");
		expect(byRole("button", "Revoke", dialog)).toBeTruthy();
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/clients");
		expect(document.activeElement).toBe(byRole("link", "Reading tablet"));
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
			"aplicación",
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
