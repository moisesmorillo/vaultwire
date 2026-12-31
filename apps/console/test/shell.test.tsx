import { session } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	press,
	settle,
	textOf,
} from "@console/test-fixtures/mount";
import { failed, fakeServer, refused } from "@console/test-fixtures/server";
import { act } from "preact/test-utils";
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

describe("console frame messages", () => {
	it("says that a change waits for a change of another tab", async () => {
		const server = fakeServer();
		let waits: (() => void) | undefined;
		/** Keep the listener, as the real client does. */
		server.api.onWaiting = (listener) => {
			waits = listener;
			return () => undefined;
		};
		await mount("/owner/exports", { server });
		expect(waits).toBeDefined();
		waits?.();
		await settle();
		expect(byRole("status").textContent).toBe(
			"A change in another tab of this browser runs now. Your change waits for it.",
		);
	});

	it("reads the session facts again when the first read gives no answer", async () => {
		const server = fakeServer();
		let reads = 0;
		// The first read never ends. The time limit must end it, and the retry must run.
		server.onRead("/session", () => {
			reads += 1;
			return reads === 1 ? new Promise<object>(() => undefined) : session();
		});
		await mount("/owner/memory", {
			server,
			sessionRetry: 20,
			sessionTimeLimit: 40,
		});
		expect(server.reads).toEqual(["/session"]);
		for (let turn = 0; turn < 60 && reads < 2; turn += 1)
			await new Promise((resolve) => setTimeout(resolve, 25));
		await settle();
		expect(reads).toBe(2);
		// The facts arrived, so the memory screen reads its data.
		expect(server.reads).toContain("/memory");
	});

	it("says that the versions differ when the session answer has another contract", async () => {
		const server = fakeServer();
		server.onRead("/session", () => failed({ kind: "mismatch", status: 200 }));
		await mount("/owner/clients", { server, sessionRetry: 20 });
		const banner = byRole("status", /different versions/);
		expect(banner.textContent).toContain(
			"The console and the server have different versions. Reload the page to get the current console.",
		);
		expect(byRole("button", "Reload the page", banner)).toBeTruthy();
		await new Promise((resolve) => setTimeout(resolve, 120));
		// A retry cannot change the version, so the console does not read again by itself.
		expect(server.reads.filter((path) => path === "/session")).toHaveLength(1);
	});
});

describe("console frame", () => {
	it("lists each screen that exists and marks the current one", async () => {
		await mount("/owner/clients");
		expect(navNames()).toEqual([
			"Overview",
			"Activity",
			"Clients",
			"Measurements",
			"Backups",
			"Storage",
			"Memory",
			"Profile Match the system",
		]);
		const current = allByRole("link", undefined, byRole("navigation")).filter(
			(link) => link.getAttribute("aria-current") === "page",
		);
		expect(current.map(nameOf)).toEqual(["Clients"]);
		// The frame promises no screen that does not exist. Activity exists since OAB-92.5.
		expect(document.body.textContent).not.toMatch(/Folders|Requests\b/);
	});

	it("marks Overview as the current place on both forms of its URL", async () => {
		for (const path of ["/owner", "/owner/"]) {
			const app = await mount(path);
			const links = allByRole("link", undefined, byRole("navigation"));
			const current = links.filter(
				(link) => link.getAttribute("aria-current") === "page",
			);
			expect(current.map(nameOf), path).toEqual(["Overview"]);
			// Access covers `/owner/*` only, so each link to the Overview has the final slash.
			expect(current[0]?.getAttribute("href"), path).toBe("/owner/");
			await app.unmount();
		}
	});

	it("goes to the Overview URL with the final slash from another screen", async () => {
		await mount("/owner/exports");
		await click(byRole("link", "Overview", byRole("navigation")));
		expect(location.pathname).toBe("/owner/");
		expect(byRole("heading", "Overview").tagName).toBe("H1");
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
			["/owner/appearance", "Profile"],
			["/owner/profile", "Profile"],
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
		expect(navNames().slice(0, 4)).toEqual([
			"Resumen",
			"Actividad",
			"Clientes",
			"Mediciones",
		]);
		expect(document.title).toBe("Copias · Vaultwire · Consola del propietario");
		expect(byRole("button", "Crear exportación ahora")).toBeTruthy();
	});

	it("asks for a new sign-in when the session ended", async () => {
		const server = fakeServer();
		server.failAll({ kind: "session" });
		await mount("/owner/clients", { server });
		expect(byRole("alert").textContent).toContain("Your session ended");
		expect(byRole("button", "Reload and sign in")).toBeTruthy();
	});

	it("keeps an unknown memory state apart from a memory that is off", async () => {
		const server = fakeServer();
		server.onRead("/session", () => refused("unavailable", 503));
		await mount("/owner/memory", { server });
		// The owner must not read "this page does not exist" for a screen that exists.
		expect(mainText()).not.toContain("This page does not exist");
		expect(navNames()).toContain("Memory");
		expect(byRole("heading", "Memory").tagName).toBe("H1");
		expect(textOf(byRole("status", /service facts/))).toContain(
			"The console could not read the service facts, so it does not know if agent memory is on.",
		);
		// No memory data is read before the console knows that memory is on.
		expect(server.reads).not.toContain("/memory");
	});

	it("reads the session again by itself and then shows the memory screen", async () => {
		const server = fakeServer();
		server.onRead("/session", () => failed({ kind: "offline" }));
		// The second read comes after 100 ms. A third read is not due before 300 ms.
		await mount("/owner/memory", { server, sessionRetry: 100 });
		expect(allByRole("tab")).toHaveLength(0);
		server.onRead("/session", session(true));
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 160));
		});
		await settle();
		expect(server.reads.filter((read) => read === "/session")).toHaveLength(2);
		expect(allByRole("status", /service facts/)).toHaveLength(0);
		expect(byRole("tab", "Projects")).toBeTruthy();
		expect(server.reads).toContain("/memory");
	});

	it("waits longer after each failed session read", async () => {
		const server = fakeServer();
		server.onRead("/session", () => failed({ kind: "offline" }));
		await mount("/owner/clients", { server, sessionRetry: 100 });
		const count = () =>
			server.reads.filter((read) => read === "/session").length;
		expect(count()).toBe(1);
		// The waits are 100 ms, then 200 ms, then 400 ms. A constant wait gives 3 reads at 230 ms
		// and 5 reads at 480 ms. A late timer makes a count smaller, never larger.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 230));
		});
		expect(count()).toBe(2);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 250));
		});
		expect(count()).toBe(3);
	});

	it("reads the session again on the retry button, and then the dependent screen", async () => {
		const server = fakeServer();
		server.onRead("/session", () => refused("unavailable", 503));
		await mount("/owner", { server });
		const reads = server.reads.length;
		server.onRead("/session", session(true));
		await click(byRole("button", "Read the service facts again"));
		expect(server.reads.slice(reads)).toContain("/session");
		// The overview now knows that memory is on, so it reads the memory state.
		expect(server.reads.slice(reads)).toContain("/memory");
		expect(navNames()).toContain("Memory");
		expect(allByRole("status", /service facts/)).toHaveLength(0);
	});

	it("removes the memory entry when a later session read says that memory is off", async () => {
		const server = fakeServer();
		server.onRead("/session", () => refused("unavailable", 503));
		await mount("/owner/memory", { server });
		server.onRead("/session", session(false));
		await click(byRole("button", "Read the service facts again"));
		expect(navNames()).not.toContain("Memory");
		expect(mainText()).toContain("This page does not exist");
	});

	it("shows the other screens while the session facts are unknown", async () => {
		const server = fakeServer();
		server.onRead("/session", () => refused("unavailable", 503));
		await mount("/owner/clients", { server });
		expect(byRole("link", "Studio laptop")).toBeTruthy();
		await mount("/owner", { server });
		// The overview does not wait without end: it shows the parts that do not need the session.
		expect(allByRole("status", "Loading…")).toHaveLength(0);
		expect(mainText()).toContain("REST requests");
		expect(mainText()).toContain(
			"The console did not read: the state of agent memory",
		);
	});
});
