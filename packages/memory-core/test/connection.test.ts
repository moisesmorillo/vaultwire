import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer as createTlsServer } from "node:https";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { join } from "node:path";
import {
	createKeptClient,
	KEEP_CONNECTION_MS,
	type RequestTiming,
} from "@memory-core/connection";
import { MEMORY_PATHS } from "@memory-core/oauth";
import {
	type FakeReply,
	startFakeService,
	tempDir,
	withWorkRecall,
} from "@memory-core/test-fixtures/service";
import {
	MEMORY_FEATURE_WORK_RECALL,
	MEMORY_FEATURES_HEADER,
} from "@vaultwire/protocol";
import { describe, expect, it, onTestFinished } from "vitest";

/** Start a service that answers the memory routes, and count its connections. */
async function countedService() {
	const service = await startFakeService({
		[`POST ${MEMORY_PATHS.recall}`]: () => ({ status: 200, body: { ok: 1 } }),
		[`POST ${MEMORY_PATHS.capture}`]: () => ({ status: 200, body: { ok: 1 } }),
		[`POST ${MEMORY_PATHS.token}`]: () => ({ status: 200, body: { ok: 1 } }),
	});
	const sockets: Socket[] = [];
	service.server.on("connection", (socket) => sockets.push(socket));
	service.server.keepAliveTimeout = 60_000;
	return { ...service, sockets };
}

/** POST an empty JSON object to `path` with `client`. */
function post(
	client: ReturnType<typeof createKeptClient>,
	url: string,
	signal?: AbortSignal,
) {
	return client.fetch(url, {
		method: "POST",
		headers: { authorization: "Bearer t", "content-type": "application/json" },
		body: "{}",
		signal,
	});
}

/** {@link countedService} whose public metadata path, the warm request, gives `reply`. */
async function warmService(reply: FakeReply) {
	const service = await startFakeService({
		"GET /.well-known/oauth-protected-resource/memory": () => reply,
		[`POST ${MEMORY_PATHS.recall}`]: () => ({ status: 200, body: { ok: 1 } }),
	});
	const sockets: Socket[] = [];
	service.server.on("connection", (socket) => sockets.push(socket));
	return { ...service, sockets };
}

/** Start an HTTPS service with a certificate that no client trusts, and count its use. */
async function tlsService() {
	const folder = await tempDir();
	const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
	execFileSync(
		"openssl",
		`req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout ${key} -out ${cert}`.split(
			" ",
		),
		{ stdio: "ignore" },
	);
	let requests = 0;
	let connections = 0;
	const names: string[] = [];
	const server = createTlsServer(
		{
			key: await readFile(key),
			cert: await readFile(cert),
			SNICallback: (name, done) => {
				names.push(name);
				done(null);
			},
		},
		(_request, response) => {
			requests += 1;
			response.end("{}");
		},
	);
	server.on("connection", () => {
		connections += 1;
	});
	onTestFinished(() => void server.close());
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	const { port } = server.address() as AddressInfo;
	return {
		origin: `https://localhost:${port}`,
		connections: () => connections,
		requests: () => requests,
		/** Host names that clients asked for in the TLS setup. */
		names,
	};
}

describe("createKeptClient", () => {
	it("sends two recalls on one connection and reports the phases", async () => {
		const service = await countedService();
		const timings: RequestTiming[] = [];
		const client = createKeptClient({ onTiming: (item) => timings.push(item) });
		for (let index = 0; index < 2; index += 1) {
			const reply = await post(client, service.origin + MEMORY_PATHS.recall);
			expect(reply.status).toBe(200);
			expect(await reply.json()).toEqual({ ok: 1 });
		}
		client.close();
		expect(service.sockets).toHaveLength(1);
		expect(service.seen[0]?.headers.authorization).toBe("Bearer t");
		expect(
			timings.map((item) => [item.path, item.reused, item.status]),
		).toEqual([
			[MEMORY_PATHS.recall, false, 200],
			[MEMORY_PATHS.recall, true, 200],
		]);
		for (const item of timings)
			for (const phase of [item.connect_ms, item.send_ms, item.wait_ms])
				expect(phase).toBeGreaterThanOrEqual(0);
	});

	it("keeps the header that names the features of the Worker", async () => {
		const service = await startFakeService({
			[`POST ${MEMORY_PATHS.recall}`]: () =>
				withWorkRecall({ status: 200, body: { ok: 1 } }),
			[`POST ${MEMORY_PATHS.capture}`]: () => ({ status: 200, body: {} }),
		});
		const client = createKeptClient();
		const named = await post(client, service.origin + MEMORY_PATHS.recall);
		const plain = await post(client, service.origin + MEMORY_PATHS.capture);
		client.close();
		expect(named.headers.get(MEMORY_FEATURES_HEADER)).toBe(
			MEMORY_FEATURE_WORK_RECALL,
		);
		expect(plain.headers.get(MEMORY_FEATURES_HEADER)).toBeNull();
	});

	it("never reuses a connection for a token or a capture request", async () => {
		const service = await countedService();
		const client = createKeptClient();
		await post(client, service.origin + MEMORY_PATHS.recall);
		await post(client, service.origin + MEMORY_PATHS.token);
		await post(client, service.origin + MEMORY_PATHS.capture);
		client.close();
		expect(service.sockets).toHaveLength(3);
	});

	it("sends a recall again when the server closed the kept connection", async () => {
		const service = await countedService();
		const client = createKeptClient();
		await post(client, service.origin + MEMORY_PATHS.recall);
		// The server resets the connection at the next bytes, before any reply.
		service.sockets[0]?.removeAllListeners("data");
		service.sockets[0]?.on("data", () => service.sockets[0]?.resetAndDestroy());
		const reply = await post(client, service.origin + MEMORY_PATHS.recall);
		client.close();
		expect(reply.status).toBe(200);
		expect(service.sockets).toHaveLength(2);
	});

	it("does not send again when a new connection fails", async () => {
		const service = await countedService();
		service.server.removeAllListeners("request");
		let requests = 0;
		service.server.on("request", (request) => {
			requests += 1;
			request.socket.resetAndDestroy();
		});
		const client = createKeptClient();
		await expect(
			post(client, service.origin + MEMORY_PATHS.recall),
		).rejects.toThrow();
		client.close();
		expect(requests).toBe(1);
	});

	it("opens a new connection after the keep time on the wall clock", async () => {
		const service = await countedService();
		let now = 1_000_000;
		const client = createKeptClient({ now: () => now });
		await post(client, service.origin + MEMORY_PATHS.recall);
		now += KEEP_CONNECTION_MS + 1;
		await post(client, service.origin + MEMORY_PATHS.recall);
		client.close();
		expect(service.sockets).toHaveLength(2);
	});

	it("stops at the abort signal and reports an aborted request", async () => {
		const service = await startFakeService({
			[`POST ${MEMORY_PATHS.recall}`]: () => ({ hang: true }),
		});
		const timings: RequestTiming[] = [];
		const client = createKeptClient({ onTiming: (item) => timings.push(item) });
		await expect(
			post(
				client,
				service.origin + MEMORY_PATHS.recall,
				AbortSignal.timeout(100),
			),
		).rejects.toThrow();
		client.close();
		expect(timings[0]?.status).toBeNull();
		expect(timings[0]?.wait_ms).toBeGreaterThan(0);
	});

	it("does not send again after an abort on a kept connection", async () => {
		const service = await countedService();
		const timings: RequestTiming[] = [];
		const client = createKeptClient({ onTiming: (item) => timings.push(item) });
		await post(client, service.origin + MEMORY_PATHS.recall);
		service.server.removeAllListeners("request");
		service.server.on("request", () => {});
		await expect(
			post(
				client,
				service.origin + MEMORY_PATHS.recall,
				AbortSignal.timeout(100),
			),
		).rejects.toThrow();
		client.close();
		expect(timings.map((item) => [item.reused, item.status])).toEqual([
			[false, 200],
			[true, null],
		]);
	});

	it("rejects a reply with a status that no Response can hold", async () => {
		// The HTTP parser of Node accepts any three digits.
		const server = createServer((socket) => {
			socket.on("error", () => {});
			socket.once("data", () =>
				socket.end("HTTP/1.1 999 Odd\r\ncontent-length: 2\r\n\r\n{}"),
			);
		});
		onTestFinished(() => void server.close());
		await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
		const { port } = server.address() as AddressInfo;
		const client = createKeptClient();
		await expect(
			post(client, `http://127.0.0.1:${port}${MEMORY_PATHS.recall}`),
		).rejects.toThrow("status");
		client.close();
	});

	it("stops at a reply that is too large", async () => {
		const service = await startFakeService({
			[`POST ${MEMORY_PATHS.recall}`]: () => ({
				status: 200,
				body: "x".repeat(4 * 1024 * 1024),
			}),
		});
		const client = createKeptClient();
		await expect(
			post(client, service.origin + MEMORY_PATHS.recall),
		).rejects.toThrow("too large");
		client.close();
	});

	it("refuses a server whose certificate is not trusted", async () => {
		const { origin, requests } = await tlsService();
		const client = createKeptClient();
		// A kept connection and a connection of its own both check the certificate.
		for (const path of [MEMORY_PATHS.recall, MEMORY_PATHS.token])
			await expect(post(client, origin + path)).rejects.toThrow(/certificate/);
		client.close();
		expect(requests()).toBe(0);
	});

	it("follows no redirect", async () => {
		const service = await startFakeService({
			[`POST ${MEMORY_PATHS.recall}`]: () => ({ status: 307 }),
		});
		const client = createKeptClient();
		const reply = await post(client, service.origin + MEMORY_PATHS.recall);
		client.close();
		expect(reply.status).toBe(307);
		expect(service.seen).toHaveLength(1);
	});

	it("warms one connection that the first recall then uses", async () => {
		const service = await countedService();
		const client = createKeptClient();
		await client.warm(service.origin);
		await post(client, service.origin + MEMORY_PATHS.recall);
		client.close();
		expect(service.sockets).toHaveLength(1);
		expect(service.seen[0]?.method).toBe("GET");
		expect(service.seen[0]?.headers.authorization).toBeUndefined();
	});

	it("does not warm an origin that already has a connection", async () => {
		const service = await countedService();
		const client = createKeptClient();
		await post(client, service.origin + MEMORY_PATHS.handshake);
		// The recall starts in the same moment, so a warm request would take its connection.
		await Promise.all([
			client.warm(service.origin),
			post(client, service.origin + MEMORY_PATHS.recall),
		]);
		client.close();
		expect(service.sockets).toHaveLength(1);
		expect(service.seen).toHaveLength(2);
	});

	it("gives a connection that still opens to the first request", async () => {
		const service = await countedService();
		const timings: RequestTiming[] = [];
		const client = createKeptClient({ onTiming: (item) => timings.push(item) });
		const warming = client.warm(service.origin);
		const reply = await post(client, service.origin + MEMORY_PATHS.recall);
		await warming;
		client.close();
		expect(reply.status).toBe(200);
		expect(service.sockets).toHaveLength(1);
		// The recall keeps the connection open, so the warm request has no use.
		expect(service.seen.map((item) => item.path)).toEqual([
			MEMORY_PATHS.recall,
		]);
		expect(timings[0]?.connect_ms).toBeGreaterThan(0);
	});

	it("waits for an open warm request and then uses its connection", async () => {
		const service = await warmService({ status: 200, delayMs: 40 });
		const client = createKeptClient();
		void client.warm(service.origin);
		await expect.poll(() => service.seen.length, { interval: 2 }).toBe(1);
		await post(client, service.origin + MEMORY_PATHS.recall);
		client.close();
		expect(service.sockets).toHaveLength(1);
		expect(service.seen).toHaveLength(2);
	});

	it("opens its own connection when the warm request gets no answer", async () => {
		const service = await warmService({ hang: true });
		const client = createKeptClient();
		void client.warm(service.origin);
		await expect.poll(() => service.seen.length, { interval: 2 }).toBe(1);
		const started = performance.now();
		const reply = await post(client, service.origin + MEMORY_PATHS.recall);
		expect(reply.status).toBe(200);
		expect(performance.now() - started).toBeLessThan(1_000);
		expect(service.sockets).toHaveLength(2);
	});

	it("survives a warm connection that fails", async () => {
		const service = await countedService();
		const origin = service.origin;
		await new Promise<void>((resolve) => service.server.close(() => resolve()));
		const client = createKeptClient();
		const warming = client.warm(origin);
		await expect(post(client, origin + MEMORY_PATHS.recall)).rejects.toThrow();
		await warming;
		await client.warm(origin);
		client.close();
	});

	it("closes a connection that still opens", async () => {
		const service = await countedService();
		const client = createKeptClient();
		const warming = client.warm(service.origin);
		client.close();
		await warming;
		// Time for the server to see a connection that stayed open by mistake.
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(service.sockets.filter((socket) => !socket.destroyed)).toEqual([]);
		expect(service.seen).toEqual([]);
	});

	it("never gives an opening connection to a request for another service", async () => {
		const [warmed, other] = [await countedService(), await countedService()];
		const client = createKeptClient();
		const warming = client.warm(warmed.origin);
		await post(client, other.origin + MEMORY_PATHS.recall);
		await warming;
		client.close();
		expect(other.seen.map((item) => item.path)).toEqual([MEMORY_PATHS.recall]);
		expect(warmed.seen.map((item) => item.path)).not.toContain(
			MEMORY_PATHS.recall,
		);
	});

	it("gives an opening TLS connection to the first request and checks the certificate", async () => {
		const { origin, connections, requests, names } = await tlsService();
		const client = createKeptClient();
		const warming = client.warm(origin);
		await expect(post(client, origin + MEMORY_PATHS.recall)).rejects.toThrow(
			/certificate/,
		);
		await warming;
		client.close();
		expect(connections()).toBe(1);
		// The Cloudflare edge needs the host name to choose the certificate.
		expect(names).toEqual(["localhost"]);
		expect(requests()).toBe(0);
	});
});
