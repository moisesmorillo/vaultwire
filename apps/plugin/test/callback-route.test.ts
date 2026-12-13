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
import { routeAuthorizationCallback } from "../src/memory/callback-route";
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
		const owner = new OwnerSession(origin, {
			transport,
			getClientId: () => "enrolled-client",
			openBrowser: () => undefined,
			statusChanged: () => undefined,
		});

		const ownerUrl = await owner.approve();
		const deviceUrl = await device.connect();
		expect(stateOf(deviceUrl)).not.toBe(stateOf(ownerUrl));

		const deviceRoute = routeAuthorizationCallback(
			{ code: "device-code", state: stateOf(deviceUrl) },
			{ owner, device },
		);
		expect(deviceRoute?.target).toBe("device");
		await deviceRoute?.completion;
		expect(statuses.at(-1)).toBe("connected");
		expect(credentials.value?.client_id).toBe("new-device-client");
		expect(journalClientId).toBe("new-device-client");
		expect(owner.status()).toBe("approving");

		const ownerRoute = routeAuthorizationCallback(
			{ code: "owner-code", state: stateOf(ownerUrl) },
			{ owner, device },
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
			},
		);
		expect(route?.target).toBe("device");
		expect(calls).toEqual(["device"]);
		expect(
			routeAuthorizationCallback({ state: "s" }, { owner: null, device: null }),
		).toBeNull();
	});
});
