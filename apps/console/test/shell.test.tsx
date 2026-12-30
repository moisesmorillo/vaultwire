import { session } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	press,
} from "@console/test-fixtures/mount";
import { fakeServer } from "@console/test-fixtures/server";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
	document.documentElement.removeAttribute("data-vw-theme");
});

/** Names of the navigation links, in order. */
function navNames(): string[] {
	return allByRole("link", undefined, byRole("navigation")).map(nameOf);
}

describe("console frame", () => {
	it("lists each screen that exists and marks the current one", async () => {
		await mount("/owner/clients");
		expect(navNames()).toEqual([
			"Overview",
			"Clients",
			"Measurements",
			"Backups",
			"Storage",
			"Memory",
			"Appearance Match the system",
		]);
		const current = allByRole("link", undefined, byRole("navigation")).filter(
			(link) => link.getAttribute("aria-current") === "page",
		);
		expect(current.map(nameOf)).toEqual(["Clients"]);
		// The frame promises no screen that does not exist.
		expect(document.body.textContent).not.toMatch(
			/Activity|Folders|Requests\b/,
		);
	});

	it("shows the host and the Worker version of the session", async () => {
		await mount("/owner");
		const service = document.querySelector(".vw-service");
		expect(nameOf(service as Element)).toBe("Service");
		expect(service?.textContent).toContain("vault.example");
		expect(service?.textContent).toContain("0.0.0-test");
	});

	it("has no memory entry and no memory screen without agent memory", async () => {
		const server = fakeServer();
		server.onRead("/session", session(false));
		await mount("/owner/memory", { server });
		expect(navNames()).not.toContain("Memory");
		expect(mainText()).toContain("This page does not exist");
		expect(server.reads).not.toContain("/memory");
	});

	it("moves between screens without a page load and gives the heading the focus", async () => {
		const { server } = await mount("/owner");
		expect(byRole("heading", "Overview").tagName).toBe("H1");
		// The first load leaves the focus where the browser put it.
		expect(document.activeElement).toBe(document.body);
		await click(byRole("link", "Backups", byRole("navigation")));
		expect(location.pathname).toBe("/owner/exports");
		const heading = byRole("heading", "Packed baseline exports");
		expect(document.activeElement).toBe(heading);
		expect(server.reads).toContain("/exports");
		// The back button of the browser changes the URL, then sends this event.
		history.replaceState(null, "", "/owner");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await press("Unused");
		expect(location.pathname).toBe("/owner");
		expect(byRole("heading", "Overview")).toBeTruthy();
	});

	it("opens each page URL of the retired pages at its screen", async () => {
		const pages = [
			["/owner/clients", "Connected clients"],
			["/owner/clients/client-laptop/grants", "Connected clients"],
			["/owner/exports", "Packed baseline exports"],
			["/owner/blob-gc", "Blob cleanup"],
			["/owner/measurements?format=html", "Service measurements"],
			["/owner/memory", "Memory"],
			[`/owner/memory/records?scope=${"a".repeat(32)}`, "Memories"],
			[`/owner/memory/import?project=${"a".repeat(32)}`, "Import"],
			["/owner/appearance", "Appearance"],
		] as const;
		for (const [path, title] of pages) {
			const app = await mount(path);
			expect(allByRole("heading").at(0)?.textContent, path).toBe(title);
			expect(allByRole("heading").at(0)?.tagName).toBe("H1");
			await app.unmount();
		}
	});

	it("names an unknown page and keeps the navigation", async () => {
		await mount("/owner/nothing");
		expect(mainText()).toContain("This page does not exist");
		expect(navNames()).toContain("Overview");
	});

	it("has a skip link to the content and one main landmark", async () => {
		await mount("/owner");
		const skip = byRole("link", "Skip to content");
		expect(skip.getAttribute("href")).toBe("#vw-main");
		expect(document.querySelectorAll("main")).toHaveLength(1);
		expect(document.querySelector("main")?.id).toBe("vw-main");
	});

	it("uses a drawer on a narrow window: the button opens it, Escape closes it, and the focus returns", async () => {
		await mount("/owner", { width: 834 });
		const frame = document.querySelector("#app > div") as HTMLElement;
		const menu = byRole("button", "Open menu");
		expect(menu.getAttribute("aria-expanded")).toBe("false");
		expect(frame.classList.contains("is-drawer")).toBe(false);
		await click(menu);
		expect(frame.classList.contains("is-drawer")).toBe(true);
		expect(menu.getAttribute("aria-expanded")).toBe("true");
		// The content cannot take the focus while the drawer covers it.
		expect(document.querySelector(".vw-main")?.hasAttribute("inert")).toBe(
			true,
		);
		expect(byRole("navigation").contains(document.activeElement)).toBe(true);
		await press("Escape");
		expect(frame.classList.contains("is-drawer")).toBe(false);
		expect(document.activeElement).toBe(menu);
		await click(menu);
		await click(byRole("link", "Storage", byRole("navigation")));
		expect(frame.classList.contains("is-drawer")).toBe(false);
		expect(location.pathname).toBe("/owner/blob-gc");
	});

	it("shows the frame in Spanish when the document language is Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		expect(navNames().slice(0, 3)).toEqual([
			"Resumen",
			"Clientes",
			"Mediciones",
		]);
		expect(document.title).toBe("Vaultwire · Consola del propietario");
		expect(byRole("button", "Crear exportación ahora")).toBeTruthy();
	});

	it("asks for a new sign-in when the session ended", async () => {
		const server = fakeServer();
		server.failAll({ kind: "session" });
		await mount("/owner/clients", { server });
		expect(byRole("alert").textContent).toContain("Your session ended");
		expect(byRole("button", "Reload and sign in")).toBeTruthy();
	});
});
