/**
 * Grant token storage outside the checkout. macOS uses the login keychain through `security`.
 * Linux uses the Secret Service through `secret-tool` when it exists. Otherwise, the store is
 * a `0600` file in a `0700` directory, the "user-only secret mount" case of the spec. No secret
 * ever goes into a command argument, because other local users can read process arguments.
 *
 * Tests and the measurement harness can select the file store on every platform with
 * `VAULTWIRE_MEMORY_SECRET_STORE=file`. This option is not for users: it works only together
 * with `VAULTWIRE_MEMORY_HOME`, so it never puts grants in the default user folders.
 * @packageDocumentation
 */
import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
	ensurePrivateDirectory,
	MemoryStoreError,
	removeFile,
	writePrivateFile,
} from "@memory-core/files";

/** Secret storage keyed by account. The adapter uses the binding ID as account. */
export interface SecretStore {
	/** Return the secret of `account`, or `undefined` when none exists. */
	get(account: string): Promise<string | undefined>;
	/** Create or replace the secret of `account`. */
	set(account: string, secret: string): Promise<void>;
	/** Delete the secret of `account`. Returns whether one existed. */
	delete(account: string): Promise<boolean>;
}

/** Result of one finished command: exit code (127 when the program is missing) and output. */
export interface CommandResult {
	/** Exit code. */
	code: number;
	/** Standard output as UTF-8. */
	stdout: string;
	/** Standard error as UTF-8. */
	stderr: string;
}

/** Run one program without a shell. `input` goes to standard input. */
export type CommandRunner = (
	command: string,
	args: readonly string[],
	options?: {
		input?: string;
		timeoutMs?: number;
		cwd?: string;
		/** Variables to add to the environment of this process. */
		env?: Record<string, string>;
	},
) => Promise<CommandResult>;

/**
 * Real {@link CommandRunner}. Starts `command` with `args` and no shell, writes `input` to
 * standard input, and kills the process after `timeoutMs` (default 5,000). `env` adds to the
 * environment of this process. A missing program gives code 127. A killed process gives
 * code 124.
 */
export const runCommand: CommandRunner = (command, args, options = {}) =>
	new Promise((resolve) => {
		const child = spawn(command, [...args], {
			cwd: options.cwd,
			env: options.env ? { ...process.env, ...options.env } : process.env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;
		/** Resolve once with `result`, and stop the kill timer. Later calls do nothing. */
		const finish = (result: CommandResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish({ code: 124, stdout: "", stderr: "" });
		}, options.timeoutMs ?? 5_000);
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.on("error", () => finish({ code: 127, stdout: "", stderr: "" }));
		child.on("close", (code) =>
			finish({
				code: code ?? 1,
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
			}),
		);
		child.stdin.on("error", () => {});
		child.stdin.end(options.input ?? "");
	});

/** Keychain service name and Secret Service attribute value of every adapter secret. */
const SERVICE = "vaultwire-memory";

/** An account must be a plain identifier, so it is safe in a path and in `security -i`. */
function checkAccount(account: string): string {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(account))
		throw new Error("Invalid secret account name.");
	return account;
}

/**
 * macOS login keychain through `/usr/bin/security`. A write uses `security -i` and sends the
 * command on standard input, with the secret as hex text, so it needs no quoting and never
 * appears in a process argument.
 */
export class KeychainSecretStore implements SecretStore {
	/** @param run - Command runner, a fake in tests. */
	constructor(private readonly run: CommandRunner) {}

	/** Read and hex-decode the secret, or `undefined` when the item is absent. */
	async get(account: string): Promise<string | undefined> {
		const result = await this.run("security", [
			"find-generic-password",
			"-s",
			SERVICE,
			"-a",
			checkAccount(account),
			"-w",
		]);
		if (result.code !== 0) return undefined;
		const value = result.stdout.trim();
		return /^(?:[0-9a-f]{2})+$/.test(value)
			? Buffer.from(value, "hex").toString("utf8")
			: undefined;
	}

	/** Create or update the item. Throws when `security` fails. */
	async set(account: string, secret: string): Promise<void> {
		const encoded = Buffer.from(secret, "utf8").toString("hex");
		const result = await this.run("security", ["-i"], {
			input: `add-generic-password -U -s ${SERVICE} -a ${checkAccount(account)} -w ${encoded}\n`,
		});
		if (result.code !== 0) throw new Error("Keychain write failed.");
	}

	/** Delete the item and return whether it existed. */
	async delete(account: string): Promise<boolean> {
		const result = await this.run("security", [
			"delete-generic-password",
			"-s",
			SERVICE,
			"-a",
			checkAccount(account),
		]);
		return result.code === 0;
	}
}

/** Linux Secret Service through `secret-tool`. The secret goes on standard input. */
export class SecretToolStore implements SecretStore {
	/** @param run - Command runner, a fake in tests. */
	constructor(private readonly run: CommandRunner) {}

	/** Read the secret, or `undefined` when none matches. */
	async get(account: string): Promise<string | undefined> {
		const result = await this.run("secret-tool", [
			"lookup",
			"service",
			SERVICE,
			"account",
			checkAccount(account),
		]);
		return result.code === 0 && result.stdout !== ""
			? result.stdout
			: undefined;
	}

	/** Store the secret. Throws when `secret-tool` fails. */
	async set(account: string, secret: string): Promise<void> {
		const result = await this.run(
			"secret-tool",
			[
				"store",
				"--label=Vaultwire memory grant",
				"service",
				SERVICE,
				"account",
				checkAccount(account),
			],
			{ input: secret },
		);
		if (result.code !== 0) throw new Error("Secret Service write failed.");
	}

	/** Clear the secret and return whether `secret-tool` reported success. */
	async delete(account: string): Promise<boolean> {
		const result = await this.run("secret-tool", [
			"clear",
			"service",
			SERVICE,
			"account",
			checkAccount(account),
		]);
		return result.code === 0;
	}
}

/** One `0600` file per account in a `0700` directory. */
export class FileSecretStore implements SecretStore {
	/** @param directory - Private directory of the secret files. */
	constructor(private readonly directory: string) {}

	/** Path of the secret file of `account`. */
	private path(account: string): string {
		return join(this.directory, `${checkAccount(account)}.secret`);
	}

	/** Read the secret file, or `undefined` when it is absent. */
	async get(account: string): Promise<string | undefined> {
		try {
			return await readFile(this.path(account), "utf8");
		} catch {
			return undefined;
		}
	}

	/** Replace the secret file in one step. */
	async set(account: string, secret: string): Promise<void> {
		await ensurePrivateDirectory(this.directory);
		await writePrivateFile(this.path(account), secret);
	}

	/** Delete the secret file and return whether it existed. */
	async delete(account: string): Promise<boolean> {
		return removeFile(this.path(account));
	}
}

/** Environment variable that selects the file store for tests and the measurement harness. */
export const SECRET_STORE_ENV = "VAULTWIRE_MEMORY_SECRET_STORE";

/** Error code of a Node file system error, or `undefined`. */
function fileErrorCode(error: unknown): string | undefined {
	return typeof error === "object" && error !== null && "code" in error
		? String((error as { code: unknown }).code)
		: undefined;
}

/**
 * Check the folders from `home` down to `directory` before the file store uses them. Each
 * folder that exists must be a real directory, not a symbolic link. The user `uid` must own it,
 * and no group or other user may write it, because another user could swap a secret file. A
 * folder that does not exist yet passes: the store creates it with mode `0700`. With `uid`
 * `undefined` (a platform without user IDs), the owner check does not run. Throws
 * {@link MemoryStoreError} when `directory` is not inside `home` or a folder fails. The message
 * names the failure class only.
 */
async function checkFileStoreFolders(
	home: string,
	directory: string,
	uid: number | undefined,
): Promise<void> {
	const inside = relative(home, directory);
	if (inside === "" || inside.startsWith("..") || isAbsolute(inside))
		throw new MemoryStoreError(
			"The secret folder is not inside VAULTWIRE_MEMORY_HOME.",
		);
	let path = home;
	for (const segment of ["", ...inside.split(sep)]) {
		path = segment === "" ? path : join(path, segment);
		let info: Awaited<ReturnType<typeof lstat>>;
		try {
			info = await lstat(path);
		} catch (error) {
			if (fileErrorCode(error) === "ENOENT") return;
			throw error;
		}
		if (info.isSymbolicLink() || !info.isDirectory())
			throw new MemoryStoreError(
				"The secret folder path holds a symbolic link or a file.",
			);
		if (uid !== undefined && info.uid !== uid)
			throw new MemoryStoreError(
				"Another user owns a folder of the secret folder path.",
			);
		if ((info.mode & 0o022) !== 0)
			throw new MemoryStoreError(
				"Other users can write a folder of the secret folder path.",
			);
	}
}

/**
 * Pick the secret store of this platform: the keychain on macOS, `secret-tool` on Linux when
 * `command -v secret-tool` finds it, else the file store under `fileDirectory`.
 *
 * `VAULTWIRE_MEMORY_SECRET_STORE=file` in `env` selects the file store on every platform, for
 * tests and the measurement harness only. It needs `VAULTWIRE_MEMORY_HOME`, and `fileDirectory`
 * must be inside that folder (see {@link checkFileStoreFolders}). Without the memory home, with
 * another value, or with an unsafe folder, the selection throws {@link MemoryStoreError} and
 * never falls back to another store. `uid` is the user that must own each folder, this
 * process's user by default. Tests pass another user ID to check the refusal.
 */
export async function selectSecretStore(
	platform: NodeJS.Platform,
	fileDirectory: string,
	run: CommandRunner,
	env: NodeJS.ProcessEnv = process.env,
	uid: number | undefined = process.getuid?.(),
): Promise<SecretStore> {
	const requested = env[SECRET_STORE_ENV];
	if (requested !== undefined && requested !== "") {
		if (requested !== "file")
			throw new MemoryStoreError(
				`${SECRET_STORE_ENV} accepts only the value "file".`,
			);
		const home = env.VAULTWIRE_MEMORY_HOME;
		if (!home)
			throw new MemoryStoreError(
				`${SECRET_STORE_ENV}=file needs VAULTWIRE_MEMORY_HOME.`,
			);
		await checkFileStoreFolders(home, fileDirectory, uid);
		return new FileSecretStore(fileDirectory);
	}
	if (platform === "darwin") return new KeychainSecretStore(run);
	const probe = await run("/bin/sh", ["-c", "command -v secret-tool"], {
		timeoutMs: 1_000,
	});
	return probe.code === 0
		? new SecretToolStore(run)
		: new FileSecretStore(fileDirectory);
}
