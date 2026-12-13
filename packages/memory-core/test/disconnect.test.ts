import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { disconnect } from "@memory-core/disconnect";
import { proposeCandidate } from "@memory-core/propose";
import { automaticRecall } from "@memory-core/recall";
import { listStaged } from "@memory-core/staging";
import {
	enrolledService,
	type FakeReply,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	git,
	handshakeReply,
	makeRepository,
	recallReply,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Token reply of the fake token endpoint before the disconnect. */
const TOKENS: FakeReply = {
	status: 200,
	body: {
		access_token: FIXTURE_ACCESS,
		refresh_token: FIXTURE_REFRESH,
		token_type: "bearer",
		expires_in: 3600,
		scope: "memory:recall memory:capture",
	},
};

/**
 * Enroll, stage one candidate, then answer later handshakes with `handshake`. After the
 * enrollment, the token endpoint answers a revocation with `revocation`, default `200`.
 */
async function boundWithCandidate(
	handshake: () => FakeReply,
	revocation: () => FakeReply = () => ({ status: 200 }),
) {
	let enrolled = false;
	const fixture = await enrolledService({
		"POST /memory/v1/handshake": () =>
			enrolled ? handshake() : handshakeReply(),
		"POST /memory/v1/recall": () => recallReply([]),
		"POST /oauth/token": () => (enrolled ? revocation() : TOKENS),
	});
	const context = {
		sessionKey: "claude-1",
		hostSessionId: "session-0001",
		cwd: fixture.repository.path,
	};
	await automaticRecall(fixture.runtime, {
		...context,
		turnId: "t1",
		prompt: "parseRemote",
		startedAt: performance.now(),
	});
	await proposeCandidate(fixture.runtime, context, {
		schema_version: 1,
		kind: "decision",
		condition: "When disconnecting",
		learning: "Staged candidates go away with the grant.",
		evidence: [{ type: "user_statement", observation: "Owner." }],
		source: "docs/spec.md",
		recalled_ids: [],
	});
	enrolled = true;
	fixture.service.seen.length = 0;
	return fixture;
}

describe("disconnect", () => {
	it("removes the local grant and confirms the remote revocation", async () => {
		const { service, runtime, repository } = await boundWithCandidate(() => ({
			status: 401,
			body: { error: "revoked", message: "x" },
		}));
		const report = await disconnect(runtime, { cwd: repository.path });
		expect(report).toEqual({
			local: "local_disconnected",
			remote: "remote_revoked",
			removed_candidates: 1,
		});
		const revoke = service.seen.find(
			(request) => request.path === "/oauth/token",
		);
		expect(revoke?.body).toEqual({
			token: FIXTURE_REFRESH,
			token_type_hint: "refresh_token",
			client_id: "client1",
		});
		expect(runtime.secrets.secrets.size).toBe(0);
		expect(await listStaged(runtime, "claude-1")).toHaveLength(0);
		const again = await disconnect(runtime, { cwd: repository.path });
		expect(again.local).toBe("not_bound");
	});

	it.each([
		["a handshake that still works", () => handshakeReply()],
		["a handshake that times out", () => ({ hang: true }) as const],
	])(
		"reports a pending revocation with %s and keeps a reference without secrets",
		async (_name, handshake) => {
			const { runtime, repository } = await boundWithCandidate(handshake);
			const report = await disconnect(runtime, {
				cwd: repository.path,
				timeoutMs: 300,
			});
			expect(report).toMatchObject({
				local: "local_disconnected",
				remote: "remote_revocation_pending",
			});
			const pending = await readFile(
				join(runtime.directories.state, "pending-revocations.json"),
				"utf8",
			);
			expect(pending).toContain("client1");
			expect(pending).not.toContain(FIXTURE_REFRESH);
			expect(runtime.secrets.secrets.size).toBe(0);
		},
	);

	it("reports a pending revocation when the revocation fails, also when the old token gets 401", async () => {
		const { runtime, repository } = await boundWithCandidate(
			() => ({ status: 401, body: { error: "expired", message: "x" } }),
			() => ({ status: 503, body: { error: "unavailable" } }),
		);
		const report = await disconnect(runtime, { cwd: repository.path });
		expect(report).toEqual({
			local: "local_disconnected",
			remote: "remote_revocation_pending",
			removed_candidates: 1,
		});
		const pending = await readFile(
			join(runtime.directories.state, "pending-revocations.json"),
			"utf8",
		);
		expect(pending).toContain("client1");
	});

	it.each([
		["no origin", (path: string) => git(path, "remote", "remove", "origin")],
		[
			"a refused remote",
			(path: string) =>
				git(path, "remote", "set-url", "origin", "file:///tmp/elsewhere"),
		],
		[
			"an ambiguous remote",
			(path: string) =>
				git(
					path,
					"config",
					"--add",
					"remote.origin.url",
					"git@github.com:o/r.git",
				),
		],
	])(
		"finds the binding by the common Git directory alone with %s",
		async (_name, change) => {
			const { runtime, repository } = await boundWithCandidate(() => ({
				status: 401,
				body: { error: "revoked", message: "x" },
			}));
			change(repository.path);
			const report = await disconnect(runtime, { cwd: repository.path });
			expect(report).toEqual({
				local: "local_disconnected",
				remote: "remote_revoked",
				removed_candidates: 1,
			});
			expect(runtime.secrets.secrets.size).toBe(0);
		},
	);

	it("deletes the local grant before the remote revocation", async () => {
		let secretsAtRevocation = -1;
		const fixture = await boundWithCandidate(
			() => ({ status: 401, body: { error: "revoked", message: "x" } }),
			() => {
				secretsAtRevocation = fixture.runtime.secrets.secrets.size;
				return { status: 200 };
			},
		);
		await disconnect(fixture.runtime, { cwd: fixture.repository.path });
		expect(secretsAtRevocation).toBe(0);
	});

	it("reports an unbound repository", async () => {
		const { path } = await makeRepository();
		expect(await disconnect(await testRuntime(), { cwd: path })).toEqual({
			local: "not_bound",
			remote: "not_attempted",
			removed_candidates: 0,
		});
	});
});
