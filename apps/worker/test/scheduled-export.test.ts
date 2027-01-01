import { env } from "cloudflare:test";
import type { Env } from "@worker/env";
import worker from "@worker/index";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Scheduled entry contract used to call the Worker handler with a fake Vault namespace. */
type ScheduledWorker = typeof worker & {
	scheduled?: (
		controller: { scheduledTime: number; cron: string },
		env: Env,
		context: ExecutionContext,
	) => Promise<void>;
};

describe("scheduled packed exports", () => {
	afterEach(() => vi.restoreAllMocks());

	/**
	 * Send one scheduled event for each UTC time of `times` to the Worker, with a Vault that
	 * records each start. Gives the identity time of each export that the Worker started.
	 */
	async function startsFor(times: readonly string[]): Promise<string[]> {
		const started: string[] = [];
		const bindings = {
			...env,
			SERVICE_ORIGIN: "https://vault.example.test",
			VAULT_OBJECT_NAME: "stable-vault-object",
			VAULTS: {
				idFromName: (name: string) => name,
				get: () => ({
					startScheduledPackedExport: async (createdAt: string) => {
						started.push(createdAt);
						return {
							epoch: "e".repeat(32),
							created_at: createdAt,
							status: "queued",
							size: null,
							failure: null,
						};
					},
				}),
			} as unknown as Env["VAULTS"],
		} as Env;
		for (const time of times)
			await (worker as ScheduledWorker).scheduled?.(
				// An hourly cron, as a configuration older than the schedule of 3 hours sends it.
				{ scheduledTime: Date.parse(time), cron: "0 * * * *" },
				bindings,
				{} as ExecutionContext,
			);
		return started;
	}

	it("starts no export for a scheduled time at 01:00 or 02:00 UTC, and no log line", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await startsFor(["2026-11-07T01:00:00.000Z", "2026-11-07T02:00:00.000Z"]),
		).toEqual([]);
		expect(info).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
	});

	it("starts one export for a scheduled time at 03:00 UTC", async () => {
		expect(await startsFor(["2026-11-07T03:00:00.000Z"])).toEqual([
			"2026-11-07T03:00:00.000Z",
		]);
	});

	it("starts one export at each third UTC hour of a day of hourly events", async () => {
		const day = Array.from({ length: 24 }, (_, hour) =>
			new Date(Date.UTC(2026, 10, 7, hour)).toISOString(),
		);
		expect(await startsFor(day)).toEqual(
			[0, 3, 6, 9, 12, 15, 18, 21].map((hour) =>
				new Date(Date.UTC(2026, 10, 7, hour)).toISOString(),
			),
		);
	});

	it("starts one export at 06:00 after a missed 03:00 slot, and no second one to catch up", async () => {
		expect(
			await startsFor([
				"2026-11-07T00:00:00.000Z",
				"2026-11-07T01:00:00.000Z",
				"2026-11-07T02:00:00.000Z",
				// The event of 03:00 never came.
				"2026-11-07T04:00:00.000Z",
				"2026-11-07T05:00:00.000Z",
				"2026-11-07T06:00:00.000Z",
			]),
		).toEqual(["2026-11-07T00:00:00.000Z", "2026-11-07T06:00:00.000Z"]);
	});

	it("targets the canonical service vault and records a busy skip", async () => {
		const calls: Array<{ host: string; createdAt: string }> = [];
		const targetHost = "vault.example.test";
		const objectName = "stable-vault-object";
		const scheduledAt = Date.parse("2026-11-07T06:00:00.000Z");
		const bindings = {
			...env,
			SERVICE_ORIGIN: `https://${targetHost}`,
			VAULT_OBJECT_NAME: objectName,
			VAULTS: {
				idFromName: (name: string) => name,
				get: (id: string) => ({
					startScheduledPackedExport: async (createdAt: string) => {
						calls.push({ host: id, createdAt });
						return null;
					},
				}),
			} as unknown as Env["VAULTS"],
		} as Env;
		const log = vi.spyOn(console, "info").mockImplementation(() => {});
		const handler = (worker as ScheduledWorker).scheduled;
		expect(handler).toBeTypeOf("function");
		if (!handler) return;

		await handler(
			{ scheduledTime: scheduledAt, cron: "0 */3 * * *" },
			bindings,
			{} as ExecutionContext,
		);

		expect(calls).toEqual([
			{ host: objectName, createdAt: "2026-11-07T06:00:00.000Z" },
		]);
		expect(log).toHaveBeenCalledWith(
			JSON.stringify({
				event: "scheduled_export_skipped",
				reason: "export_already_running",
				created_at: "2026-11-07T06:00:00.000Z",
			}),
		);
	});

	it("logs a scheduled export that failed, with its fixed reason", async () => {
		const bindings = {
			...env,
			SERVICE_ORIGIN: "https://vault.example.test",
			VAULT_OBJECT_NAME: "stable-vault-object",
			VAULTS: {
				idFromName: (name: string) => name,
				get: () => ({
					startScheduledPackedExport: async (createdAt: string) => ({
						epoch: "e".repeat(32),
						created_at: createdAt,
						status: "failed",
						size: null,
						failure: { kind: "export_capture_failed" },
					}),
				}),
			} as unknown as Env["VAULTS"],
		} as Env;
		const log = vi.spyOn(console, "warn").mockImplementation(() => {});
		await (worker as ScheduledWorker).scheduled?.(
			{
				scheduledTime: Date.parse("2026-11-07T06:00:00.000Z"),
				cron: "0 */3 * * *",
			},
			bindings,
			{} as ExecutionContext,
		);
		expect(log).toHaveBeenCalledWith(
			JSON.stringify({
				event: "scheduled_export_failed",
				reason: "export_capture_failed",
				created_at: "2026-11-07T06:00:00.000Z",
			}),
		);
	});

	it("logs a scheduled export whose start throws, and throws again for the error metric", async () => {
		const bindings = {
			...env,
			SERVICE_ORIGIN: "https://vault.example.test",
			VAULT_OBJECT_NAME: "stable-vault-object",
			VAULTS: {
				idFromName: (name: string) => name,
				get: () => ({
					startScheduledPackedExport: async () => {
						throw new Error("fault at notes/secret.md");
					},
				}),
			} as unknown as Env["VAULTS"],
		} as Env;
		const log = vi.spyOn(console, "warn").mockImplementation(() => {});
		await expect(
			(worker as ScheduledWorker).scheduled?.(
				{
					scheduledTime: Date.parse("2026-11-07T06:00:00.000Z"),
					cron: "0 */3 * * *",
				},
				bindings,
				{} as ExecutionContext,
			),
		).rejects.toThrow("fault at notes/secret.md");
		// The reason is fixed. The line holds no text of the fault.
		expect(log.mock.calls).toEqual([
			[
				JSON.stringify({
					event: "scheduled_export_failed",
					reason: "export_start_threw",
					created_at: "2026-11-07T06:00:00.000Z",
				}),
			],
		]);
		log.mockRestore();
	});

	it("does not select a vault when the object name is missing", async () => {
		const idFromName = vi.fn();
		const bindings = {
			...env,
			SERVICE_ORIGIN: "https://service.example",
			VAULT_OBJECT_NAME: undefined,
			VAULTS: { idFromName } as unknown as Env["VAULTS"],
		} as Env;
		const handler = (worker as ScheduledWorker).scheduled;
		expect(handler).toBeTypeOf("function");
		if (!handler) return;

		await handler(
			{
				scheduledTime: Date.parse("2026-11-07T06:00:00.000Z"),
				cron: "0 */3 * * *",
			},
			bindings,
			{} as ExecutionContext,
		);

		expect(idFromName).not.toHaveBeenCalled();
	});

	it("does not select a vault when the service origin is missing", async () => {
		const idFromName = vi.fn();
		const bindings = {
			...env,
			SERVICE_ORIGIN: undefined,
			VAULTS: { idFromName } as unknown as Env["VAULTS"],
		} as Env;
		const handler = (worker as ScheduledWorker).scheduled;
		expect(handler).toBeTypeOf("function");
		if (!handler) return;

		await handler(
			{
				scheduledTime: Date.parse("2026-11-07T06:00:00.000Z"),
				cron: "0 */3 * * *",
			},
			bindings,
			{} as ExecutionContext,
		);

		expect(idFromName).not.toHaveBeenCalled();
	});

	it("does not select a vault for a non-origin service URL", async () => {
		const idFromName = vi.fn();
		const bindings = {
			...env,
			SERVICE_ORIGIN: "https://service.example/path",
			VAULTS: { idFromName } as unknown as Env["VAULTS"],
		} as Env;
		const handler = (worker as ScheduledWorker).scheduled;
		expect(handler).toBeTypeOf("function");
		if (!handler) return;

		await handler(
			{
				scheduledTime: Date.parse("2026-11-07T06:00:00.000Z"),
				cron: "0 */3 * * *",
			},
			bindings,
			{} as ExecutionContext,
		);

		expect(idFromName).not.toHaveBeenCalled();
	});
});
