import type { DeviceCredential } from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";
import {
	DeviceSession,
	type DeviceSessionStatus,
} from "../src/auth/device-session";
import type {
	CredentialStorage,
	CredentialWriteTransaction,
} from "../src/infrastructure/credential-storage";
import type {
	OAuthTransport,
	OAuthTransportResponse,
} from "../src/infrastructure/oauth-transport";
import {
	RecentOwnerConsents,
	routeAuthorizationCallback,
} from "../src/memory/callback-route";
import { OwnerSession } from "../src/memory/owner-session";

const origin = "https://service.test";

/** Credential store that keeps one synthetic device credential in memory. */
class MemoryCredentials implements CredentialStorage {
	warning = null;
	value: DeviceCredential | null = null;
	/** Returns the stored synthetic credential. */
	async read(): Promise<DeviceCredential | null> {
		return this.value;
	}
	/** Stores a copy of the synthetic credential. */
	async write(value: DeviceCredential): Promise<void> {
		this.value = structuredClone(value);
	}
	/** Removes the synthetic credential. */
	async clear(): Promise<void> {
		this.value = null;
	}
	/** Runs one write transaction directly against this store. */
	async runWriteTransaction<T>(
		action: (transaction: CredentialWriteTransaction) => Promise<T>,
	): Promise<T> {
		return action({
			read: () => this.read(),
			write: (value) => this.write(value),
			clear: () => this.clear(),
		});
	}
}

/** Answers discovery, registration and both token exchanges with synthetic data. */
class SharedTransport implements OAuthTransport {
	/** Returns synthetic OAuth data. The token type depends on the requested resource. */
	async request(
		url: string,
		options?: Record<string, unknown>,
	): Promise<unknown> {
		if (url.endsWith("oauth-authorization-server"))
			return {
				issuer: origin,
				registration_endpoint: `${origin}/oauth/register`,
				authorization_endpoint: `${origin}/authorize`,
				token_endpoint: `${origin}/oauth/token`,
				response_types_supported: ["code"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				code_challenge_methods_supported: ["S256"],
			};
		if (url.endsWith("oauth/register"))
			return { client_id: "new-device-client" };
		const form = new URLSearchParams(String(options?.body));
		if (form.get("resource") === `${origin}/console`)
			return {
				access_token: "owner-token",
				token_type: "Bearer",
				expires_in: 900,
				scope: "owner:memory",
			};
		return {
			access_token: "device-access",
			refresh_token: "device-refresh",
			token_type: "Bearer",
			expires_in: 3600,
			scope: "vault:read vault:write vault:delete",
		};
	}
	/** Returns an empty successful response. */
	async requestResponse(): Promise<OAuthTransportResponse> {
		return { status: 200, headers: {}, text: "{}" };
	}
}

/** Reads the `state` value of one authorization URL. */
function stateOf(url: string): string {
	return new URL(url).searchParams.get("state") ?? "";
}

describe("authorization callback route", () => {
	it("completes device enrollment while an owner approval waits, then the owner approval", async () => {
		const transport = new SharedTransport();
		const credentials = new MemoryCredentials();
		const statuses: DeviceSessionStatus[] = [];
		let journalClientId: string | null = null;
		const device = new DeviceSession(origin, {
			transport,
			credentials,
			getDeviceName: () => "Synthetic laptop",
			getClientId: () => journalClientId,
			openBrowser: () => undefined,
			setClientId: async (clientId) => {
				journalClientId = clientId;
			},
			statusChanged: (status) => statuses.push(status),
		});
		const recentOwnerStates = new RecentOwnerConsents();
		const owner = new OwnerSession(origin, {
			transport,
			getClientId: () => "enrolled-client",
			openBrowser: () => undefined,
			statusChanged: () => undefined,
			rememberConsentState: (state, expiresAt) =>
				recentOwnerStates.remember(state, expiresAt),
		});

		const ownerUrl = await owner.approve();
		const deviceUrl = await device.connect();
		expect(stateOf(deviceUrl)).not.toBe(stateOf(ownerUrl));

		const deviceRoute = routeAuthorizationCallback(
			{ code: "device-code", state: stateOf(deviceUrl) },
			{ owner, device, recentOwnerStates },
		);
		expect(deviceRoute?.target).toBe("device");
		await deviceRoute?.completion;
		expect(statuses.at(-1)).toBe("connected");
		expect(credentials.value?.client_id).toBe("new-device-client");
		expect(journalClientId).toBe("new-device-client");
		expect(owner.status()).toBe("approving");

		const ownerRoute = routeAuthorizationCallback(
			{ code: "owner-code", state: stateOf(ownerUrl) },
			{ owner, device, recentOwnerStates },
		);
		expect(ownerRoute?.target).toBe("owner");
		await ownerRoute?.completion;
		expect(owner.status()).toBe("approved");
		expect(credentials.value?.access_token).toBe("device-access");
	});

	it("sends every callback to the device session when no owner approval waits", () => {
		const calls: string[] = [];
		const route = routeAuthorizationCallback(
			{ code: "c", state: "s" },
			{
				owner: null,
				device: {
					callback: async () => {
						calls.push("device");
					},
				},
				recentOwnerStates: new RecentOwnerConsents(),
			},
		);
		expect(route?.target).toBe("device");
		expect(calls).toEqual(["device"]);
		expect(
			routeAuthorizationCallback(
				{ state: "s" },
				{
					owner: null,
					device: null,
					recentOwnerStates: new RecentOwnerConsents(),
				},
			),
		).toBeNull();
	});

	it("drops a late owner callback without the device session", async () => {
		const transport = new SharedTransport();
		const recentOwnerStates = new RecentOwnerConsents();
		const deviceCalls: Array<Record<string, string>> = [];
		const device = {
			callback: async (params: Record<string, string>) => {
				deviceCalls.push(params);
			},
		};
		/** Builds one owner session that records its consents in the shared list. */
		const makeOwner = () =>
			new OwnerSession(origin, {
				transport,
				getClientId: () => "enrolled-client",
				openBrowser: () => undefined,
				statusChanged: () => undefined,
				rememberConsentState: (state, expiresAt) =>
					recentOwnerStates.remember(state, expiresAt),
			});

		const owner = makeOwner();
		const replaced = stateOf(await owner.approve());
		await owner.approve();
		const secondApproval = routeAuthorizationCallback(
			{ code: "c", state: replaced },
			{ owner, device, recentOwnerStates },
		);
		expect(secondApproval?.target).toBe("stale_owner");
		await expect(secondApproval?.completion).rejects.toThrow();

		const closedState = stateOf(await owner.approve());
		owner.close();
		const closedView = routeAuthorizationCallback(
			{ code: "c", state: closedState },
			{ owner: null, device, recentOwnerStates },
		);
		expect(closedView?.target).toBe("stale_owner");
		await expect(closedView?.completion).rejects.toThrow();

		const oldOrigin = makeOwner();
		const oldState = stateOf(await oldOrigin.approve());
		oldOrigin.close();
		const newOrigin = makeOwner();
		const changedServer = routeAuthorizationCallback(
			{ code: "c", state: oldState },
			{ owner: newOrigin, device, recentOwnerStates },
		);
		expect(changedServer?.target).toBe("stale_owner");
		await expect(changedServer?.completion).rejects.toThrow();
		expect(deviceCalls).toEqual([]);
	});

	it("keeps a bounded list of recent owner states that expire with the consent", () => {
		let now = 0;
		const recent = new RecentOwnerConsents(() => now);
		for (let index = 0; index < 9; index += 1)
			recent.remember(`state-${index}`, 1_000);
		expect(recent.recognizes("state-0")).toBe(false);
		expect(recent.recognizes("state-1")).toBe(true);
		expect(recent.recognizes("state-8")).toBe(true);
		now = 1_000;
		expect(recent.recognizes("state-8")).toBe(false);
		expect(recent.recognizes("")).toBe(false);
	});

	it("drops a duplicate of a completed owner callback quietly", async () => {
		const transport = new SharedTransport();
		const recentOwnerStates = new RecentOwnerConsents();
		const deviceCalls: Array<Record<string, string>> = [];
		const device = {
			callback: async (params: Record<string, string>) => {
				deviceCalls.push(params);
			},
		};
		const owner = new OwnerSession(origin, {
			transport,
			getClientId: () => "enrolled-client",
			openBrowser: () => undefined,
			statusChanged: () => undefined,
			rememberConsentState: (state, expiresAt) =>
				recentOwnerStates.remember(state, expiresAt),
		});
		const state = stateOf(await owner.approve());
		const first = routeAuthorizationCallback(
			{ code: "owner-code", state },
			{ owner, device, recentOwnerStates },
		);
		await first?.completion;
		expect(owner.status()).toBe("approved");
		expect(recentOwnerStates.isUsed(state)).toBe(true);

		const duplicate = routeAuthorizationCallback(
			{ code: "owner-code", state },
			{ owner, device, recentOwnerStates },
		);
		expect(duplicate?.target).toBe("duplicate_owner");
		await expect(duplicate?.completion).resolves.toBeUndefined();
		expect(deviceCalls).toEqual([]);
	});
});
