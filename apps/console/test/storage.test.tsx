import { blobGc } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	settle,
} from "@console/test-fixtures/mount";
import {
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import type { BlobGcStatus } from "@vaultwire/protocol";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** A fake server whose blob collection has this status. */
function serverWith(status: Partial<BlobGcStatus>) {
	const server = fakeServer();
	const view = blobGc();
	server.onRead("/blob-gc", {
		...view,
		status: { ...view.status, ...status },
	});
	return server;
}

/** The step that the run is at. */
function currentSteps(): string[] {
	return Array.from(
		document.querySelectorAll('ol[aria-label="Collection steps"] li'),
	)
		.filter((step) => step.getAttribute("aria-current") === "step")
		.map((step) => step.textContent ?? "");
}

describe("storage screen", () => {
	it("shows the inventory, the run phase and the marked counts", async () => {
		await mount("/owner/blob-gc");
		expect(byRole("heading", "Blob cleanup").tagName).toBe("H1");
		expect(mainText()).toContain(
			"Review unreferenced blob inventory and run one bounded collection batch.",
		);
		const facts = document.querySelector(
			'dl[aria-label="Blob collection observations"]',
		);
		expect(Array.from(facts?.children ?? [], (fact) => nameOf(fact))).toEqual([
			"Unreferenced blobs 12",
			"Reclaimable bytes 3.4 MB",
			"Run phase marking Marked blobs: 4. Marked bytes: 1.2 MB.",
		]);
		expect(mainText()).toContain(
			"Dry run: 12 unreferenced blobs, 3.4 MB reclaimable.",
		);
		expect(mainText()).toContain("Marked counts: 4 blobs, 1.2 MB.");
		expect(mainText()).toContain(
			"Each request and alarm handles one bounded batch.",
		);
		expect(byRole("heading", "Collection safety")).toBeTruthy();
		expect(mainText()).toContain(
			"Backups are excluded. The mark fence protects published blobs.",
		);
	});

	it.each([
		["idle", "Inventory"],
		["marking", "Mark"],
		["deleting", "Delete"],
	] as const)(
		"marks the step of the %s phase as current",
		async (phase, step) => {
			await mount("/owner/blob-gc", { server: serverWith({ phase }) });
			expect(currentSteps()).toEqual([step]);
			expect(
				Array.from(
					document.querySelectorAll('ol[aria-label="Collection steps"] li'),
					(item) => item.textContent,
				),
			).toEqual(["Inventory", "Mark", "Delete", "Clear"]);
		},
	);

	it("says nothing about the delete request while none is open", async () => {
		await mount("/owner/blob-gc");
		expect(mainText()).not.toContain("delete request");
		expect(mainText()).not.toContain("Delete outcome");
		expect(mainText()).toContain("No collection failure.");
	});

	it("says that a delete request is active", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({ delete_state: "active" }),
		});
		expect(mainText()).toContain(
			"A delete request is active. Its claim stays until R2 reports settlement.",
		);
	});

	it("says that the delete outcome is unknown and that a retry cannot clear it", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({ delete_state: "unknown" }),
		});
		expect(mainText()).toContain(
			"Delete outcome is unknown. Marks and publication remain blocked. An owner retry cannot clear this claim.",
		);
	});

	it("says that the collection failed and that marks remain", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({ failure: "blob_gc_unavailable" }),
		});
		expect(mainText()).toContain(
			"Collection failed. Marks remain for a retry.",
		);
		expect(mainText()).not.toContain("No collection failure.");
	});

	it("runs one batch, names the new phase and reads the inventory again", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", { ...blobGc().status, phase: "deleting" });
		await mount("/owner/blob-gc", { server });
		const reads = server.reads.length;
		const button = byRole("button", "Confirm or continue blob collection");
		expect(blocked(button)).toBe(false);
		await click(button);
		expect(server.changes).toEqual([{ path: "/blob-gc", body: {} }]);
		expect(byRole("status").textContent).toBe(
			"One collection batch ran. The phase is deleting.",
		);
		expect(server.reads.slice(reads)).toEqual(["/blob-gc"]);
	});

	it("shows a running batch and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/blob-gc", held.answer);
		await mount("/owner/blob-gc", { server });
		const button = byRole(
			"button",
			"Confirm or continue blob collection",
		) as HTMLButtonElement;
		await click(button);
		expect(blocked(button)).toBe(true);
		expect(button.textContent).toBe("Working…");
		await click(button);
		expect(server.changes).toHaveLength(1);
		held.open(blobGc().status);
		await settle();
		expect(allByRole("alert")).toHaveLength(0);
	});

	it.each([
		["the collection outage", () => refused("blob_gc_unavailable", 503)],
		["a refused state", () => refused("csrf_rejected", 403)],
		["an outage with another code", () => refused("unavailable", 503)],
	])(
		"does not offer a new batch after %s, because the batch possibly ran, until a read succeeds",
		async (_label, answer) => {
			const server = fakeServer();
			server.onChange("/blob-gc", answer);
			await mount("/owner/blob-gc", { server, pollInterval: 40 });
			// The inventory read after the change fails.
			server.onRead("/blob-gc", () => failed({ kind: "offline" }));
			const start = "Confirm or continue blob collection";
			await click(byRole("button", start));
			const alert = byRole("alert").textContent ?? "";
			expect(alert).toContain(
				"The console did not get the result of this change. The change is possibly complete.",
			);
			expect(alert).not.toContain("Try again");
			expect(mainText()).not.toContain("{");
			expect(blocked(byRole("button", start))).toBe(true);
			await click(byRole("button", start));
			expect(server.changes).toHaveLength(1);
			server.onRead("/blob-gc", blobGc());
			for (let turn = 0; turn < 40; turn += 1) {
				if (!blocked(byRole("button", start))) break;
				await new Promise((resolve) => setTimeout(resolve, 50));
				await settle();
			}
			expect(blocked(byRole("button", start))).toBe(false);
		},
	);

	it("says that the result is unknown when no answer arrived for the batch", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", () => failed({ kind: "offline" }));
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Confirm or continue blob collection"));
		expect(byRole("alert").textContent).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/blob-gc");
		expect(byRole("heading", "Limpieza de blobs")).toBeTruthy();
		expect(document.querySelector('[aria-current="step"]')?.textContent).toBe(
			"Marcar",
		);
	});
});
