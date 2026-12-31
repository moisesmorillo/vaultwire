// @vitest-environment node
import type { ApiResult } from "@console/api";
import { ChangeStore } from "@console/changes";
import { describe, expect, it } from "vitest";

/** A result with data. */
const DONE: ApiResult<string> = { ok: true, data: "done" };

describe("change store", () => {
	it("clears the running state when the change function throws, and counts the result as unknown", async () => {
		const store = new ChangeStore();
		const owner = {};
		const result = await store.run<string>("exports", owner, "create", () => {
			throw new Error("synthetic failure");
		});
		expect(result).toEqual({ ok: false, failure: { kind: "unknown" } });
		const area = store.read("exports");
		expect(area.pending).toBeNull();
		expect(area.failed).toEqual({ id: "create", failure: { kind: "unknown" } });
		// The change possibly left the browser, so a read must come before the next change.
		expect(area.doubt).not.toBeNull();
	});

	it("clears the running state when the change function rejects", async () => {
		const store = new ChangeStore();
		await store.run<string>("exports", {}, "create", () =>
			Promise.reject(new DOMException("No lock", "SecurityError")),
		);
		expect(store.read("exports").pending).toBeNull();
	});

	it("runs one change for a resource, and frees the resource after a change that was not sent", async () => {
		const store = new ChangeStore();
		let sent = 0;
		/** A change that the console did not send. */
		const refusedLock = async (): Promise<ApiResult<string>> => {
			sent += 1;
			await Promise.resolve();
			return { ok: false, failure: { kind: "not_sent", reason: "lock" } };
		};
		const first = store.run("exports", {}, "create", refusedLock);
		expect(await store.run("exports", {}, "create", refusedLock)).toBeNull();
		// Another resource is not behind this one.
		expect(await store.run("blob-gc", {}, "collect", async () => DONE)).toBe(
			DONE,
		);
		await first;
		expect(sent).toBe(1);
		const area = store.read("exports");
		expect([area.pending, area.doubt]).toEqual([null, null]);
		expect(await store.run("exports", {}, "create", async () => DONE)).toBe(
			DONE,
		);
	});

	it("keeps the guard of an unknown result until its own verification, in each view", async () => {
		const store = new ChangeStore();
		const calls: string[] = [];
		store.subscribe("exports", () => calls.push("changed"));
		await store.run<string>("exports", {}, "create", async () => ({
			ok: false,
			failure: { kind: "unknown" },
		}));
		const doubt = store.read("exports").doubt;
		if (doubt === null) throw new Error("The result must be in doubt");
		expect(await store.run("exports", {}, "create", async () => DONE)).toBe(
			null,
		);
		// A view that leaves does not release the guard, and it keeps the reason.
		store.markSeen("exports");
		store.leave("exports");
		expect(store.read("exports").failed).not.toBeNull();
		// A read from before the end of the change proves nothing.
		store.verify("exports", doubt - 1);
		expect(store.read("exports").doubt).toBe(doubt);
		store.verify("exports", doubt);
		expect(store.read("exports").doubt).toBeNull();
		expect(calls.length).toBeGreaterThanOrEqual(3);
		expect(await store.run("exports", {}, "create", async () => DONE)).toBe(
			DONE,
		);
	});

	it("drops a failure that the owner saw when the view leaves, and keeps one that no view showed", async () => {
		const store = new ChangeStore();
		/** A refusal of the server. */
		const refusedChange = async (): Promise<ApiResult<string>> => ({
			ok: false,
			failure: {
				kind: "refused",
				status: 409,
				code: "client_removal_blocked",
				message: "Blocked",
			},
		});
		await store.run("clients", {}, "remove:a", refusedChange);
		store.leave("clients");
		expect(store.read("clients").failed?.id).toBe("remove:a");
		store.markSeen("clients");
		store.leave("clients");
		expect(store.read("clients").failed).toBeNull();
	});
});
