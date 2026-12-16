/**
 * Enrollment and isolated homes of the memory measurement harness.
 *
 * Each host run gets its own temporary home: a memory home (`VAULTWIRE_MEMORY_HOME`) with the
 * file secret store (`VAULTWIRE_MEMORY_SECRET_STORE=file`), a host config folder, and synthetic
 * Git repositories with synthetic remotes. No run touches the user's keychain, host config or
 * real repositories.
 *
 * Enrollment runs the real `vaultwire-memory enroll` program bundle of the host package as a
 * child process. The program opens the consent page with the system opener (`open` on macOS,
 * `xdg-open` elsewhere). The harness puts a shim with that name first on the `PATH` of the
 * enroll child only. The shim posts the consent URL to a loopback control server of the
 * harness. The harness then approves the consent as the owner with a synthetic Access JWT. The
 * program receives the code on its own loopback callback and stores the grant in the file store.
 * @packageDocumentation
 */
import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	approveMemoryConsent,
	type LocalWorker,
} from "@worker-tooling/memory-measure/worker";

/** Promise form of `execFile` for the enroll program. */
const run = promisify(execFile);

/** Synthetic remote of the two fixture projects. */
export const SYNTHETIC_REMOTES = {
	alpha: "https://github.com/vaultwire-synthetic/measure-alpha.git",
	beta: "https://github.com/vaultwire-synthetic/measure-beta.git",
} as const;

/** Name of one synthetic fixture project. */
export type SyntheticProject = keyof typeof SYNTHETIC_REMOTES;

/** Folders of one isolated host home. */
export interface IsolatedHome {
	/** Root of the home. The caller deletes it. */
	root: string;
	/** `HOME` of the host processes. */
	home: string;
	/** `VAULTWIRE_MEMORY_HOME` of the host processes. */
	memoryHome: string;
	/** Host config folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME` or the Pi agent folder). */
	hostConfig: string;
	/** Synthetic repository checkout of each fixture project. */
	repositories: Record<SyntheticProject, string>;
}

/** Source files of each synthetic checkout that the output of a failed command can name. */
const FAILURE_FILES = 64;

/** Path of the synthetic source file number `index`, which Git tracks in each checkout. */
export function failurePath(index: number): string {
	return `src/client/part-${index % FAILURE_FILES}.ts`;
}

/**
 * Write the files that a failure signature needs and let Git track them. A signature holds a path,
 * a test name or an error code of the project only when the checkout has it.
 */
async function writeTrackedFiles(path: string): Promise<void> {
	const files: Record<string, string> = {
		"src/client/socket.ts": "export const reset = 'ERR_ALPHA_SOCKET_RESET';\n",
		"test/client.test.ts": 'it("keeps the socket", () => {});\n',
	};
	for (let index = 0; index < FAILURE_FILES; index += 1)
		files[failurePath(index)] = `export const part = ${index};\n`;
	for (const folder of ["src/client", "test"])
		await mkdir(join(path, folder), { recursive: true });
	for (const [name, text] of Object.entries(files))
		await writeFile(join(path, name), text);
	git(path, "add", "-A");
}

/** Run one Git command in `cwd` with a synthetic author, so no user Git identity is read. */
export function git(cwd: string, ...args: string[]): void {
	execFileSync("git", args, {
		cwd,
		stdio: "ignore",
		env: {
			PATH: process.env.PATH,
			HOME: cwd,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "Measurement fixture",
			GIT_AUTHOR_EMAIL: "fixture@example.test",
			GIT_COMMITTER_NAME: "Measurement fixture",
			GIT_COMMITTER_EMAIL: "fixture@example.test",
		},
	});
}

/**
 * Create one isolated home under a new temporary folder. The memory home has mode `0700`, as
 * the file secret store requires. Each fixture project gets a repository with one empty commit
 * and its synthetic `origin` remote.
 */
export async function createIsolatedHome(label: string): Promise<IsolatedHome> {
	const root = await mkdtemp(join(tmpdir(), `vw-measure-${label}-`));
	const home = join(root, "home");
	const memoryHome = join(root, "memory");
	const hostConfig = join(root, "host-config");
	for (const folder of [home, memoryHome, hostConfig])
		await mkdir(folder, { recursive: true, mode: 0o700 });
	const repositories = {} as Record<SyntheticProject, string>;
	for (const project of Object.keys(SYNTHETIC_REMOTES) as SyntheticProject[]) {
		const path = join(root, "repos", project);
		await mkdir(path, { recursive: true });
		git(path, "init", "-q", "-b", "main");
		git(path, "remote", "add", "origin", SYNTHETIC_REMOTES[project]);
		await writeTrackedFiles(path);
		git(path, "commit", "-q", "-m", "fixture");
		repositories[project] = path;
	}
	return { root, home, memoryHome, hostConfig, repositories };
}

/**
 * Delete one isolated home. A detached retry of a host can still write a state file while the
 * delete runs, so the delete repeats for a short time when a folder is not empty.
 */
export async function removeHome(home: IsolatedHome): Promise<void> {
	await rm(home.root, {
		recursive: true,
		force: true,
		maxRetries: 10,
		retryDelay: 100,
	});
}

/**
 * Environment of every memory process of one isolated home: the memory home, the file secret
 * store, the local CA when the target is the local Worker, and a minimal `PATH`. It carries no
 * variable of the user's environment apart from `PATH`.
 */
export function memoryEnv(
	isolated: IsolatedHome,
	worker: { caPath?: string },
): Record<string, string> {
	return {
		PATH: process.env.PATH ?? "/usr/bin:/bin",
		HOME: isolated.home,
		VAULTWIRE_MEMORY_HOME: isolated.memoryHome,
		VAULTWIRE_MEMORY_SECRET_STORE: "file",
		...(worker.caPath === undefined
			? {}
			: { NODE_EXTRA_CA_CERTS: worker.caPath }),
	};
}

/** Loopback control server that approves each consent URL that an opener shim posts. */
export interface ConsentDesk {
	/** URL that the opener shim posts to. */
	url: string;
	/** Number of consents that failed, for the enroll error message. */
	failures(): number;
	/** Stop the server. */
	close(): Promise<void>;
}

/**
 * Start the consent desk on `127.0.0.1`. Each `POST /consent` body is one consent URL. The desk
 * approves it with {@link approveMemoryConsent} and answers `204`, or `500` on a failure.
 */
export async function openConsentDesk(
	worker: Pick<LocalWorker, "origin" | "signer" | "fetch">,
): Promise<ConsentDesk> {
	let failed = 0;
	const server: Server = createServer((request, response) => {
		if (request.method !== "POST" || request.url !== "/consent") {
			response.writeHead(404).end();
			return;
		}
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			approveMemoryConsent(worker, Buffer.concat(chunks).toString("utf8")).then(
				() => response.writeHead(204).end(),
				() => {
					failed += 1;
					response.writeHead(500).end();
				},
			);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}/consent`,
		failures: () => failed,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

/**
 * Write the `open` and `xdg-open` shims into `<root>/opener-bin`. Each shim posts its first
 * argument to the consent desk and exits. Returns the folder for the front of `PATH`.
 */
async function writeOpenerShims(
	root: string,
	deskUrl: string,
): Promise<string> {
	const bin = join(root, "opener-bin");
	await mkdir(bin, { recursive: true, mode: 0o700 });
	const script = `#!/bin/sh\nexec node -e 'fetch(process.argv[1], { method: "POST", body: process.argv[2] }).catch(() => {})' ${JSON.stringify(deskUrl)} "$1"\n`;
	for (const name of ["open", "xdg-open"]) {
		await writeFile(join(bin, name), script);
		await chmod(join(bin, name), 0o755);
	}
	return bin;
}

/** Outcome of one enroll program run: its exit code and whether it reported success. */
export interface EnrollOutcome {
	/** Exit code of the program. */
	code: number;
	/** Whether the program printed its success line. */
	enrolled: boolean;
}

/**
 * Enroll the repository of `project` in `isolated` with the program bundle at `programPath`.
 * With a consent desk, the opener shims are on the `PATH` of this child only. Without a desk,
 * the program opens the system browser and the owner approves by hand (live target). Resolves
 * with the exit code. The program prints the consent URL, which the harness drops here. The
 * URL never reaches a report.
 */
export async function enrollRepository(options: {
	isolated: IsolatedHome;
	project: SyntheticProject;
	programPath: string;
	worker: { origin: string; caPath?: string };
	desk?: ConsentDesk;
	timeoutMs?: number;
}): Promise<EnrollOutcome> {
	const env = memoryEnv(options.isolated, options.worker);
	const path =
		options.desk === undefined
			? env.PATH
			: `${await writeOpenerShims(options.isolated.root, options.desk.url)}:${env.PATH}`;
	try {
		const { stdout } = await run(
			"node",
			[options.programPath, "enroll", "--origin", options.worker.origin],
			{
				cwd: options.isolated.repositories[options.project],
				env: { ...env, PATH: path ?? "" },
				timeout: options.timeoutMs ?? 60_000,
			},
		);
		return { code: 0, enrolled: stdout.includes("Enrolled ") };
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		return { code: typeof code === "number" ? code : 1, enrolled: false };
	}
}
