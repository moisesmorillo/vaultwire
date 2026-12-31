import {
	type ClientRegistryGateway,
	revokeClient,
} from "@worker/application/clients";
import type { Env } from "@worker/env";
import { createProviderGrantCleanup } from "@worker/infrastructure/auth/oauth";
import { deriveProviderUserId } from "@worker/infrastructure/auth/provider-identity";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Synthetic Access subject; it must never appear in a cleanup log. */
const OWNER = "owner-subject@example.test";
/** Synthetic client identifier; it must never appear in a cleanup log. */
const CLIENT = "client-synthetic-7f3a";
/** Synthetic provider grant identifier; it must never appear in a cleanup log. */
const GRANT = "grant-synthetic-91c2";
/** Service origin that derives the opaque `oab1_` provider user ID. */
const ORIGIN = "https://service.test";

/**
 * In-memory KV whose list is eventually consistent like production Workers KV.
 *
 * `listed` is the stale listing snapshot. A deleted or expired name stays listed while
 * `get` returns `null` for it. With `failDelete`, every delete throws an error whose
 * message holds the key name. A test can then prove that the log omits the message.
 *
 * `list` honors `limit` (default 1000) and an opaque `cursor`. Workers KV can return
 * fewer keys than `limit` before the end, so `pageSize` caps each page further.
 * `list_complete` stays false until the last page. `onList` runs before list call
 * number N (1-based) and can add a late key to the live set and the listing.
 */
function staleListKv(options: {
	live: string[];
	listed: string[];
	failDelete?: boolean;
	pageSize?: number;
	onList?: (call: number, addKey: (name: string) => void) => void;
}) {
	const live = new Set(options.live);
	const listed = new Set(options.listed);
	const calls = { list: 0, delete: 0, get: 0 };
	/** Add a key that a client writes while the cleanup pass runs. */
	const addKey = (name: string) => {
		live.add(name);
		listed.add(name);
	};
	const kv = {
		/** Return one page of the stale listing snapshot, not the live set. */
		async list(listOptions: {
			prefix: string;
			limit?: number;
			cursor?: string;
		}) {
			calls.list += 1;
			options.onList?.(calls.list, addKey);
			const all = [...listed]
				.filter((name) => name.startsWith(listOptions.prefix))
				.sort();
			const start = listOptions.cursor ? Number(listOptions.cursor) : 0;
			const size = Math.min(
				listOptions.limit ?? 1000,
				options.pageSize ?? Number.POSITIVE_INFINITY,
			);
			const end = Math.min(all.length, start + size);
			const keys = all.slice(start, end).map((name) => ({ name }));
			return end < all.length
				? { keys, list_complete: false, cursor: String(end), cacheStatus: null }
				: { keys, list_complete: true, cacheStatus: null };
		},
		/** Remove the live value only. The stale listing keeps the name. */
		async delete(name: string) {
			calls.delete += 1;
			if (options.failDelete)
				throw new TypeError(`synthetic delete failure for ${name}`);
			live.delete(name);
		},
		/** Read only live values. */
		async get(name: string) {
			calls.get += 1;
			return live.has(name) ? "{}" : null;
		},
	};
	return { kv, live, calls };
}

/** Durable registry stub that keeps grants pending until provider cleanup completes. */
function registry(pending: string[]): ClientRegistryGateway {
	/** Reject every registry method that provider cleanup must not call. */
	const unused = async () => {
		throw new Error("unused");
	};
	return {
		beginClientConsent: unused,
		registerClientGrant: unused,
		removeClient: unused,
		readClientGeneration: unused,
		sweepStaleClients: unused,
		listClients: unused,
		listClientGrants: unused,
		renameClient: unused,
		storeOwnerCsrf: unused,
		consumeOwnerCsrf: unused,
		/** Expose the still-pending grants after durable denial. */
		async revokeClient() {
			return { generation: 2, cleanup_pending: false, grants: [...pending] };
		},
		/** Retire one grant after provider cleanup completes. */
		async markGrantCleanupComplete(_clientId: string, grantId: string) {
			pending.splice(pending.indexOf(grantId), 1);
		},
	} as ClientRegistryGateway;
}

/** Run one owner revoke with the 47 calls the transport leaves after the CSRF check. */
async function revokeOnce(kv: unknown, pending: string[]) {
	const env = { OAUTH_KV: kv, SERVICE_ORIGIN: ORIGIN } as unknown as Env;
	return revokeClient(
		registry(pending),
		createProviderGrantCleanup(env),
		OWNER,
		CLIENT,
		{ remainingCalls: 47 },
	);
}

/** Serialize every recorded console.warn call so a test can search the whole log output. */
function loggedText(spy: { mock: { calls: unknown[][] } }): string {
	return JSON.stringify(spy.mock.calls);
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("provider grant cleanup under stale KV listing", () => {
	it("completes cleanup when a deleted token key is still listed", async () => {
		const opaque = await deriveProviderUserId(OWNER, ORIGIN);
		const keys = [
			`token:${opaque}:${GRANT}:access-a`,
			`grant:${opaque}:${GRANT}`,
		];
		const { kv, live, calls } = staleListKv({ live: keys, listed: keys });
		const pending = [GRANT];
		const result = await revokeOnce(kv, pending);
		expect(result?.cleanup_pending).toBe(false);
		expect({ pending, live: [...live] }).toEqual({ pending: [], live: [] });
		// The stale second listing shows only the deleted name, so the pass ends.
		expect(calls).toEqual({ list: 3, delete: 3, get: 0 });
	});

	it("follows list cursors across pages within one pass", async () => {
		const opaque = await deriveProviderUserId(OWNER, ORIGIN);
		const tokens = Array.from(
			{ length: 5 },
			(_unused, index) => `token:${opaque}:${GRANT}:access-${index}`,
		);
		const keys = [...tokens, `grant:${opaque}:${GRANT}`];
		const { kv, live, calls } = staleListKv({
			live: keys,
			listed: keys,
			pageSize: 2,
		});
		const pending = [GRANT];
		const result = await revokeOnce(kv, pending);
		expect(result?.cleanup_pending).toBe(false);
		expect({ pending, live: [...live] }).toEqual({ pending: [], live: [] });
		// Owner-subject prefix: 1 empty list. Opaque prefix: 3 pages that find 5 names,
		// then 3 pages with no new name. Deletes: 5 tokens and 2 grant records.
		expect(calls).toEqual({ list: 7, delete: 7, get: 0 });
	});

	it("deletes a key that appears only on the second listing of the same pass", async () => {
		const opaque = await deriveProviderUserId(OWNER, ORIGIN);
		const first = `token:${opaque}:${GRANT}:access-a`;
		const late = `token:${opaque}:${GRANT}:access-late`;
		const keys = [first, `grant:${opaque}:${GRANT}`];
		const { kv, live, calls } = staleListKv({
			live: keys,
			listed: keys,
			onList: (call, addKey) => {
				if (call === 3) addKey(late);
			},
		});
		const pending = [GRANT];
		const result = await revokeOnce(kv, pending);
		expect(result?.cleanup_pending).toBe(false);
		expect({ pending, live: [...live] }).toEqual({ pending: [], live: [] });
		// Lists: owner prefix, opaque first, opaque with the late key, opaque confirm.
		// Deletes: the first token, the late token, and 2 grant records.
		expect(calls).toEqual({ list: 4, delete: 4, get: 0 });
	});

	it("completes cleanup when an expired token key is listed but get returns null", async () => {
		const opaque = await deriveProviderUserId(OWNER, ORIGIN);
		const expired = `token:${opaque}:${GRANT}:expired-access`;
		const grantKey = `grant:${opaque}:${GRANT}`;
		const { kv, live } = staleListKv({
			live: [grantKey],
			listed: [expired, grantKey],
		});
		expect(await kv.get(expired)).toBeNull();
		const pending = [GRANT];
		const result = await revokeOnce(kv, pending);
		expect(result?.cleanup_pending).toBe(false);
		expect({ pending, live: [...live] }).toEqual({ pending: [], live: [] });
	});

	it("logs a sanitized budget_exhausted reason when tokens exceed the request budget", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const opaque = await deriveProviderUserId(OWNER, ORIGIN);
		const tokens = Array.from(
			{ length: 60 },
			(_unused, index) =>
				`token:${opaque}:${GRANT}:access-${String(index).padStart(2, "0")}`,
		);
		const keys = [...tokens, `grant:${opaque}:${GRANT}`];
		const { kv, live } = staleListKv({ live: keys, listed: keys });
		const pending = [GRANT];
		const result = await revokeOnce(kv, pending);
		expect(result?.cleanup_pending).toBe(true);
		expect(pending).toEqual([GRANT]);
		expect(live.has(`grant:${opaque}:${GRANT}`)).toBe(true);
		expect(warn.mock.calls).toEqual([
			["provider grant cleanup incomplete", { reason: "budget_exhausted" }],
		]);
		const output = loggedText(warn);
		for (const secret of [GRANT, opaque, "oab1_", OWNER, CLIENT, "token:"])
			expect(output).not.toContain(secret);
	});

	it("logs only the error class when provider cleanup throws", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const opaque = await deriveProviderUserId(OWNER, ORIGIN);
		const keys = [
			`token:${opaque}:${GRANT}:access-a`,
			`grant:${opaque}:${GRANT}`,
		];
		const { kv } = staleListKv({ live: keys, listed: keys, failDelete: true });
		const pending = [GRANT];
		const result = await revokeOnce(kv, pending);
		expect(result?.cleanup_pending).toBe(true);
		expect(pending).toEqual([GRANT]);
		expect(warn.mock.calls).toEqual([
			["provider grant cleanup incomplete", { reason: "exception:TypeError" }],
		]);
		const output = loggedText(warn);
		for (const secret of [
			GRANT,
			opaque,
			"oab1_",
			OWNER,
			CLIENT,
			"token:",
			"synthetic delete failure",
		])
			expect(output).not.toContain(secret);
	});
});
