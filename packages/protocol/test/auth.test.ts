import {
	ClientKindSchema,
	OwnerClientSchema,
	OwnerGrantSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

describe("owner client authority schemas", () => {
	it("accepts durable active-grant counts and per-grant revocation", () => {
		expect(
			OwnerClientSchema.parse({
				client_id: "client-1",
				name: "Client",
				kind: "agent",
				generation: 1,
				created_at: 1,
				last_seen_at: 2,
				grant_count: 2,
				active_grant_count: 1,
				cleanup_pending_count: 1,
				grants: [],
				grants_cursor: null,
			}),
		).toMatchObject({ grant_count: 2, active_grant_count: 1 });
		expect(
			OwnerGrantSchema.parse({
				grant_id: "grant-1",
				created_at: 1,
				revoked: true,
				cleanup_pending: false,
			}),
		).toMatchObject({ revoked: true, cleanup_pending: false });
	});

	it("rejects invalid active counts and non-boolean revocation state", () => {
		const client = {
			client_id: "client-1",
			name: "Client",
			kind: null,
			generation: 1,
			created_at: 1,
			last_seen_at: null,
			grant_count: 1,
			active_grant_count: 2,
			cleanup_pending_count: 0,
			grants: [],
			grants_cursor: null,
		};
		expect(OwnerClientSchema.safeParse(client).success).toBe(false);
		expect(
			OwnerClientSchema.safeParse({
				...client,
				active_grant_count: 0,
				cleanup_pending_count: 2,
			}).success,
		).toBe(false);
		expect(
			OwnerGrantSchema.safeParse({
				grant_id: "grant-1",
				created_at: 1,
				revoked: "true",
				cleanup_pending: false,
			}).success,
		).toBe(false);
	});

	it("accepts only the three client kinds or null", () => {
		const client = {
			client_id: "client-1",
			name: "Client",
			kind: null,
			generation: 0,
			created_at: 1,
			last_seen_at: null,
			grant_count: 0,
			active_grant_count: 0,
			cleanup_pending_count: 0,
			grants: [],
			grants_cursor: null,
		};
		for (const kind of ["device", "agent", "app", null])
			expect(OwnerClientSchema.safeParse({ ...client, kind }).success).toBe(
				true,
			);
		for (const kind of ["Unknown", "", "DEVICE", undefined])
			expect(OwnerClientSchema.safeParse({ ...client, kind }).success).toBe(
				false,
			);
		expect(ClientKindSchema.options).toEqual(["device", "agent", "app"]);
	});
});
