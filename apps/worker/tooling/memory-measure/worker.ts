/**
 * Local Worker of the memory measurement harness (OAB-76.7).
 *
 * The harness bundles the real `src/index.ts` with `wrangler deploy --dry-run` and the
 * `wrangler.f2-memory.jsonc` config, which enables memory and names a synthetic Access team. The
 * dry run uploads nothing. Miniflare then runs the bundle as two Workers in one local workerd
 * process, like the OAB-53 profile runner: `api` serves requests and `vault` hosts the Vault
 * Durable Object. It uses the Wrangler and Miniflare of the Workers test pool, because the workerd
 * of the pinned deploy Wrangler rejects the production compatibility flag.
 *
 * The Worker accepts only a bare HTTPS service origin, and the memory adapter binds its grant to
 * `<origin>/memory`. So workerd serves HTTPS on `127.0.0.1` with a leaf certificate that a
 * throwaway local CA signs, and the service origin is `https://127.0.0.1:<port>`. This process
 * trusts the CA through `tls.setDefaultCACertificates`. Child processes trust it through
 * `NODE_EXTRA_CA_CERTS`. The harness deletes the CA key as soon as the CA signs the leaf.
 * The Miniflare module list replaces the Wrangler module rules, which Miniflare 5 cannot
 * convert.
 *
 * The Vault gets local fakes of its Workers AI and Vectorize bindings, from a third Worker of the
 * harness: see {@link SEMANTIC_FAKE_SCRIPT}. The owner semantic budget starts at zero, so recall
 * stays literal-only and never calls them until {@link enableSemanticRecall}.
 *
 * An outbound service answers only the synthetic Access JWKS fetch and refuses every other
 * outbound request. Tokens come from the real OAuth registration, consent and code flow with a
 * synthetic Access JWT. Nothing leaves loopback.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DEVICE_CALLBACK_URI } from "@vaultwire/protocol";
import { bundleModules } from "@worker-tooling/miniflare-modules";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/** Promise form of `execFile` for `openssl` and the dry-run build. */
const run = promisify(execFile);

/** Synthetic Access team domain of `wrangler.f2-memory.jsonc`. */
const ACCESS_TEAM = "https://team.test";
/** Synthetic Access audience of `wrangler.f2-memory.jsonc`. */
const ACCESS_AUDIENCE = "synthetic-access-app";
/** Synthetic owner subject of `wrangler.f2-memory.jsonc`. */
const OWNER_SUBJECT = "synthetic-owner";
/** Redirect URI of the vault client that the harness registers for sync writes. */
const VAULT_REDIRECT = "https://measure.test/callback";

/** Synthetic Access signer whose public key the outbound service serves as the team JWKS. */
export interface AccessSigner {
	/** Serialized JWKS document with the single public signing key. */
	jwks: string;
	/** Sign a fresh owner Access JWT for the synthetic team, audience and subject. */
	assertion(): Promise<string>;
}

/** Create one RS256 key pair and an owner assertion factory. The key lives in memory only. */
export async function createAccessSigner(): Promise<AccessSigner> {
	const keys = await generateKeyPair("RS256");
	const jwk = await exportJWK(keys.publicKey);
	return {
		jwks: JSON.stringify({
			keys: [{ ...jwk, kid: "measure-owner", alg: "RS256", use: "sig" }],
		}),
		assertion: () =>
			new SignJWT({})
				.setProtectedHeader({ alg: "RS256", kid: "measure-owner" })
				.setIssuer(ACCESS_TEAM)
				.setAudience(ACCESS_AUDIENCE)
				.setSubject(OWNER_SUBJECT)
				.setIssuedAt(Math.floor(Date.now() / 1000) - 5)
				.setExpirationTime("2h")
				.sign(keys.privateKey),
	};
}

/** Subset of the Miniflare instance API that the harness uses. */
interface MiniflareInstance {
	/** Resolve with the entry URL once workerd serves requests. */
	readonly ready: Promise<URL>;
	/** Stop workerd and release its ports. */
	dispose(): Promise<void>;
}

/** One running local Worker. */
export interface LocalWorker {
	/** Service origin `https://127.0.0.1:<port>`, the only origin the Worker serves. */
	readonly origin: string;
	/** Path of the PEM CA certificate that child processes trust through `NODE_EXTRA_CA_CERTS`. */
	readonly caPath: string;
	/** Synthetic Access signer of the owner. */
	readonly signer: AccessSigner;
	/**
	 * `fetch` that trusts the local CA under Node and Bun. Node reads the default CA list that
	 * {@link startLocalWorker} extends. Bun ignores that list and reads the `tls.ca` option.
	 */
	readonly fetch: typeof fetch;
	/** Stop workerd, restore the default CA list of this process and delete the work folder. */
	stop(): Promise<void>;
}

/** Resolve the Wrangler entry of the Workers test pool; its workerd supports the prod flag. */
function wranglerEntry(): string {
	const pluginManifest = realpathSync(
		fileURLToPath(
			new URL(
				"../../node_modules/@cloudflare/vitest-plugin/package.json",
				import.meta.url,
			),
		),
	);
	return createRequire(pluginManifest).resolve("wrangler");
}

/** Ask the system for one free TCP port on `127.0.0.1`, then release it for workerd. */
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

/** PEM material of the loopback TLS listener. */
interface LoopbackTls {
	/** PEM CA certificate path. */
	caPath: string;
	/** PEM CA certificate text. */
	ca: string;
	/** PEM leaf private key text. */
	key: string;
	/** PEM leaf certificate text. */
	cert: string;
}

/**
 * Create a throwaway CA and one leaf certificate for `127.0.0.1` with `openssl`, valid for two
 * days. The function deletes the CA key and the signing request before it returns. Throws when
 * `openssl` is missing or fails.
 */
async function createLoopbackTls(directory: string): Promise<LoopbackTls> {
	await mkdir(directory, { recursive: true, mode: 0o700 });
	/** Path of one TLS file in the work folder. */
	const path = (name: string) => join(directory, name);
	await writeFile(
		path("leaf.ext"),
		"basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n",
	);
	await run("openssl", [
		"req",
		"-x509",
		"-newkey",
		"ec",
		"-pkeyopt",
		"ec_paramgen_curve:prime256v1",
		"-nodes",
		"-keyout",
		path("ca-key.pem"),
		"-out",
		path("ca.pem"),
		"-days",
		"2",
		"-subj",
		"/CN=Vaultwire memory measurement local CA",
		"-addext",
		"basicConstraints=critical,CA:TRUE",
		"-addext",
		"keyUsage=critical,keyCertSign,cRLSign",
	]);
	await run("openssl", [
		"req",
		"-newkey",
		"ec",
		"-pkeyopt",
		"ec_paramgen_curve:prime256v1",
		"-nodes",
		"-keyout",
		path("key.pem"),
		"-out",
		path("leaf.csr"),
		"-subj",
		"/CN=127.0.0.1",
	]);
	await run("openssl", [
		"x509",
		"-req",
		"-in",
		path("leaf.csr"),
		"-CA",
		path("ca.pem"),
		"-CAkey",
		path("ca-key.pem"),
		"-CAcreateserial",
		"-out",
		path("cert.pem"),
		"-days",
		"2",
		"-extfile",
		path("leaf.ext"),
	]);
	await rm(path("ca-key.pem"), { force: true });
	await rm(path("leaf.csr"), { force: true });
	return {
		caPath: path("ca.pem"),
		ca: await readFile(path("ca.pem"), "utf8"),
		key: await readFile(path("key.pem"), "utf8"),
		cert: await readFile(path("cert.pem"), "utf8"),
	};
}

/** Options of {@link startLocalWorker}. */
export interface StartOptions {
	/** Work folder for the bundle, TLS files and local persistence. The caller removes it. */
	directory: string;
	/**
	 * Test only: hold every `POST /memory/v1/recall` request for this many milliseconds before
	 * the Worker gets it. A front Worker of the harness does the hold, so the Worker code does
	 * not change. Absent: no front Worker.
	 */
	recallDelayMs?: number;
}

/**
 * Script of the test-only front Worker. It forwards every request to the `api` Worker through
 * a service binding, and holds a recall request for `RECALL_DELAY_MS` first.
 */
const DELAY_FRONT_SCRIPT = `export default {
	async fetch(request, env) {
		if (new URL(request.url).pathname === "/memory/v1/recall")
			await new Promise((resolve) => setTimeout(resolve, Number(env.RECALL_DELAY_MS)));
		return env.API.fetch(request);
	},
};
`;

/**
 * Hold of each fake embedding call, in milliseconds. It is shorter than the 550 ms semantic
 * deadline of a deliberate recall, so every held call settles in time and leaves no
 * `unconfirmed` external call. While the call waits, the recall keeps its in-flight read slot.
 */
export const SEMANTIC_HOLD_MS = 300;

/** Name of the harness Worker that serves the fake semantic bindings. */
const SEMANTIC_FAKE_NAME = "measure-semantic-fake";

/**
 * Script of the harness Worker with the fake semantic bindings, through RPC entrypoints. `FakeAi`
 * holds each embedding call for `EMBED_HOLD_MS`, then returns one zero vector of 1024
 * dimensions per text. `FakeVectors` holds nothing, finds no match and stores nothing. No call
 * leaves the workerd process, so the harness makes no Workers AI or Vectorize call.
 */
const SEMANTIC_FAKE_SCRIPT = `import { WorkerEntrypoint } from "cloudflare:workers";
export class FakeAi extends WorkerEntrypoint {
	async run(model, input) {
		await new Promise((resolve) => setTimeout(resolve, Number(this.env.EMBED_HOLD_MS)));
		return { data: input.text.map(() => new Array(1024).fill(0)) };
	}
}
export class FakeVectors extends WorkerEntrypoint {
	async query() { return { matches: [], count: 0 }; }
	async upsert() { return { mutationId: "measure-fake" }; }
	async deleteByIds() { return { mutationId: "measure-fake" }; }
	async getByIds() { return []; }
}
export default {
	fetch() { return new Response("Not found", { status: 404 }); },
};
`;

/** Harness Worker with the fake semantic bindings. */
function semanticFake(compatibilityDate: string) {
	return {
		name: SEMANTIC_FAKE_NAME,
		modules: true,
		script: SEMANTIC_FAKE_SCRIPT,
		compatibilityDate,
		bindings: { EMBED_HOLD_MS: String(SEMANTIC_HOLD_MS) },
	};
}

/** Front Worker that delays recall requests, first in the list so that it gets the requests. */
function delayFront(options: StartOptions, compatibilityDate: string) {
	return options.recallDelayMs === undefined
		? []
		: [
				{
					name: "recall-delay-front",
					modules: true,
					script: DELAY_FRONT_SCRIPT,
					compatibilityDate,
					bindings: { RECALL_DELAY_MS: String(options.recallDelayMs) },
					serviceBindings: { API: "api" },
				},
			];
}

/**
 * Bundle the Worker, start it in Miniflare on a free loopback port with HTTPS, and trust its CA
 * in this process. The Vault object name is unique per start, so two runs never share state.
 */
export async function startLocalWorker(
	options: StartOptions,
): Promise<LocalWorker> {
	const tlsDirectory = join(options.directory, "tls");
	await mkdir(tlsDirectory, { recursive: true, mode: 0o700 });
	const tls = await createLoopbackTls(tlsDirectory);
	const signer = await createAccessSigner();
	const wrangler = wranglerEntry();
	const configPath = fileURLToPath(
		new URL("../../wrangler.f2-memory.jsonc", import.meta.url),
	);
	const bundle = join(options.directory, "bundle");
	await run(
		process.execPath,
		[
			join(dirname(dirname(wrangler)), "bin", "wrangler.js"),
			"deploy",
			"--dry-run",
			"--outdir",
			bundle,
			"--config",
			configPath,
		],
		{
			cwd: dirname(configPath),
			env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
			maxBuffer: 16 * 1024 * 1024,
		},
	);
	const config = JSON.parse(
		readFileSync(configPath, "utf8")
			.split("\n")
			.filter((line) => !line.trim().startsWith("//"))
			.join("\n"),
	) as {
		compatibility_date: string;
		compatibility_flags: string[];
		vars: Record<string, string>;
	};
	const port = await freePort();
	const origin = `https://127.0.0.1:${port}`;
	const miniflareEntry = createRequire(wrangler).resolve("miniflare");
	const { Miniflare, convertV4MiniflareOptions } = (await import(
		miniflareEntry
	)) as {
		Miniflare: new (options: unknown) => MiniflareInstance;
		convertV4MiniflareOptions: (options: Record<string, unknown>) => unknown;
	};
	const previousCwd = process.cwd();
	// Miniflare fails to start the api Worker when the working directory is apps/worker (see
	// the OAB-53 runner), so the harness starts it from its work folder.
	process.chdir(options.directory);
	/** Bindings and settings shared by both Workers. */
	const shared = {
		modules: await bundleModules(bundle),
		modulesRoot: bundle,
		compatibilityDate: config.compatibility_date,
		compatibilityFlags: config.compatibility_flags,
		bindings: {
			...config.vars,
			SERVICE_ORIGIN: origin,
			VAULT_OBJECT_NAME: `memory-measure-${crypto.randomUUID()}`,
		},
		kvNamespaces: { OAUTH_KV: "oauth-kv" },
		r2Buckets: { R2_BUCKET: "blobs", BACKUP_BUCKET: "backups" },
	};
	let miniflare: MiniflareInstance | undefined;
	try {
		miniflare = new Miniflare(
			convertV4MiniflareOptions({
				host: "127.0.0.1",
				port,
				https: true,
				httpsKey: tls.key,
				httpsCert: tls.cert,
				resourcePersistencePath: join(options.directory, "state"),
				workers: [
					...delayFront(options, config.compatibility_date),
					{
						...shared,
						name: "api",
						durableObjects: {
							VAULTS: { className: "Vault", scriptName: "vault" },
						},
						/** Serve only the synthetic Access JWKS and refuse every other outbound fetch. */
						outboundService: (request: Request) =>
							request.url === `${ACCESS_TEAM}/cdn-cgi/access/certs`
								? new Response(signer.jwks, {
										headers: { "content-type": "application/json" },
									})
								: new Response("blocked", { status: 403 }),
					},
					{
						...shared,
						name: "vault",
						durableObjects: {
							VAULTS: { className: "Vault", useSQLite: true },
						},
						serviceBindings: {
							AI: { name: SEMANTIC_FAKE_NAME, entrypoint: "FakeAi" },
							MEMORY_VECTORS: {
								name: SEMANTIC_FAKE_NAME,
								entrypoint: "FakeVectors",
							},
						},
					},
					semanticFake(config.compatibility_date),
				],
			}),
		);
		await miniflare.ready;
	} catch (error) {
		// A failed start-up can leave workerd running, so dispose it before the error goes on.
		await miniflare?.dispose().catch(() => {});
		throw error;
	} finally {
		process.chdir(previousCwd);
	}
	const defaults = getCACertificates("default");
	setDefaultCACertificates([...defaults, tls.ca]);
	/** Global `fetch` with the local CA as the Bun `tls.ca` option, which Node ignores. */
	const trusted = ((input: string | URL | Request, init?: RequestInit) =>
		fetch(input, {
			...init,
			tls: { ca: tls.ca },
		} as RequestInit)) as typeof fetch;
	return {
		origin,
		caPath: tls.caPath,
		signer,
		fetch: trusted,
		stop: async () => {
			setDefaultCACertificates(defaults);
			await miniflare?.dispose();
		},
	};
}

/**
 * Turn on the semantic recall path of the local Worker as the owner: issue an owner console
 * token, read the owner revision from `GET /console/v1/memory`, then set a semantic budget of
 * 1000 recalls per day and 10000 per month at that revision. From then on each recall with a query term calls the fake embedding,
 * which holds its read slot for {@link SEMANTIC_HOLD_MS}. Throws with the status when a step
 * fails.
 */
export async function enableSemanticRecall(
	worker: Pick<LocalWorker, "origin" | "signer" | "fetch">,
): Promise<void> {
	const headers = { authorization: `Bearer ${await issueOwnerToken(worker)}` };
	const state = await worker.fetch(`${worker.origin}/console/v1/memory`, {
		headers,
	});
	if (state.status !== 200)
		throw new Error(`Owner memory state returned ${state.status}.`);
	const { owner_revision: revision } = (await state.json()) as {
		owner_revision: number;
	};
	const action = await worker.fetch(
		`${worker.origin}/console/v1/memory/actions`,
		{
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({
				action: "set_semantic_budget",
				budget: { daily_recalls: 1000, monthly_recalls: 10_000 },
				expected_owner_revision: revision,
			}),
		},
	);
	if (action.status !== 200)
		throw new Error(`Owner semantic budget action returned ${action.status}.`);
	await action.body?.cancel();
}

/**
 * Throw when one OAuth step returns an unexpected status. The message names the step and the
 * status only, never a body, code or token.
 */
function requireStatus(
	step: string,
	response: Response,
	expected: number,
): void {
	if (response.status !== expected)
		throw new Error(`OAuth ${step} returned ${response.status}`);
}

/** First `value` of the form field `name` in a consent page, or `undefined`. */
function formValue(html: string, name: string): string | undefined {
	const match = new RegExp(`name="${name}" value="([^"]*)"`).exec(html);
	return match?.[1]
		?.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}

/**
 * Act as the owner's browser for one memory consent URL: open the page with an Access assertion,
 * approve the default project choice (the bound alias, or a new project), and follow the
 * redirect to the adapter's loopback callback. The adapter then exchanges the code itself.
 * Throws with the step and status when a step fails.
 */
export async function approveMemoryConsent(
	worker: Pick<LocalWorker, "origin" | "signer" | "fetch">,
	authorizeUrl: string,
): Promise<void> {
	const url = new URL(authorizeUrl);
	if (url.origin !== worker.origin)
		throw new Error("Consent URL is not on the local Worker origin.");
	const assertion = await worker.signer.assertion();
	const consent = await worker.fetch(url, {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	requireStatus("consent page", consent, 200);
	const html = await consent.text();
	const form = new URLSearchParams({
		handle: formValue(html, "handle") ?? "",
		decision: "approve",
	});
	const remote = formValue(html, "memory_remote");
	const project = formValue(html, "memory_project");
	if (remote !== undefined) form.set("memory_remote", remote);
	if (project !== undefined) form.set("memory_project", project);
	const approval = await worker.fetch(`${worker.origin}/authorize/consent`, {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie: consent.headers.get("set-cookie")?.split(";")[0] ?? "",
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: form,
	});
	requireStatus("consent approval", approval, 302);
	const location = new URL(approval.headers.get("location") ?? "");
	if (location.hostname !== "127.0.0.1" || location.protocol !== "http:")
		throw new Error("Consent redirect is not a loopback callback.");
	const callback = await worker.fetch(location);
	requireStatus("loopback callback", callback, 200);
	await callback.body?.cancel();
}

/** One token request through the real registration, Access consent and PKCE code flow. */
interface TokenRequest {
	/** Client name of the registration. */
	clientName: string;
	/** Only redirect URI of the registration. */
	redirect: string;
	/** Space-separated scopes. */
	scope: string;
	/** Protected resource URI of the token. */
	resource: string;
	/** Extra consent form fields, for example the vault scope choices. */
	fields: Array<[string, string]>;
}

/**
 * Register a public client, approve its consent as the owner with a synthetic Access JWT, and
 * exchange the code with PKCE. Returns the access token. Throws with the step and status when a
 * step fails.
 */
async function issueToken(
	worker: Pick<LocalWorker, "origin" | "signer" | "fetch">,
	request: TokenRequest,
): Promise<string> {
	const registration = await worker.fetch(`${worker.origin}/oauth/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: request.clientName,
			redirect_uris: [request.redirect],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	requireStatus("registration", registration, 201);
	const { client_id: clientId } = (await registration.json()) as {
		client_id: string;
	};
	const verifier = crypto.randomUUID() + crypto.randomUUID();
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	const challenge = Buffer.from(digest).toString("base64url");
	const assertion = await worker.signer.assertion();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: request.redirect,
		scope: request.scope,
		state: "measure",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: request.resource,
	});
	const consent = await worker.fetch(`${worker.origin}/authorize?${query}`, {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	requireStatus("consent page", consent, 200);
	const html = await consent.text();
	const approval = await worker.fetch(`${worker.origin}/authorize/consent`, {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie: consent.headers.get("set-cookie")?.split(";")[0] ?? "",
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: new URLSearchParams([
			["handle", formValue(html, "handle") ?? ""],
			["decision", "approve"],
			...request.fields,
		]),
	});
	requireStatus("consent approval", approval, 302);
	const code =
		new URL(
			approval.headers.get("location") ?? "https://invalid/",
		).searchParams.get("code") ?? "";
	const token = await worker.fetch(`${worker.origin}/oauth/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: clientId,
			code,
			redirect_uri: request.redirect,
			code_verifier: verifier,
			resource: request.resource,
		}),
	});
	requireStatus("token exchange", token, 200);
	return ((await token.json()) as { access_token: string }).access_token;
}

/**
 * Issue one vault token with `vault:read vault:write vault:delete` for the origin resource
 * through the real registration, Access consent and PKCE code flow. The harness uses it for
 * ordinary sync writes and to inspect the vault for seeded secrets.
 */
export function issueVaultToken(
	worker: Pick<LocalWorker, "origin" | "signer" | "fetch">,
): Promise<string> {
	const scope = "vault:read vault:write vault:delete";
	return issueToken(worker, {
		clientName: "Vaultwire memory measurement vault client",
		redirect: VAULT_REDIRECT,
		scope,
		resource: worker.origin,
		fields: scope.split(" ").map((value): [string, string] => ["scope", value]),
	});
}

/**
 * Issue one owner console token with exactly `owner:memory` for `<origin>/console`. The Worker
 * gives that scope only to a plugin client, so the client registers only the plugin callback
 * URI. The harness exchanges the code itself, so no app opens.
 */
function issueOwnerToken(
	worker: Pick<LocalWorker, "origin" | "signer" | "fetch">,
): Promise<string> {
	return issueToken(worker, {
		clientName: "Vaultwire memory measurement owner client",
		redirect: DEVICE_CALLBACK_URI,
		scope: "owner:memory",
		resource: `${worker.origin}/console`,
		fields: [],
	});
}
