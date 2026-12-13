/**
 * Grant token storage outside the checkout. macOS uses the login keychain through `security`.
 * Linux uses the Secret Service through `secret-tool` when it exists. Otherwise, the store is
 * a `0600` file in a `0700` directory, the "user-only secret mount" case of the spec. No secret
 * ever goes into a command argument, because other local users can read process arguments.
 * @packageDocumentation
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	ensurePrivateDirectory,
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

/**
 * Pick the secret store of this platform: the keychain on macOS, `secret-tool` on Linux when
 * `command -v secret-tool` finds it, else the file store under `fileDirectory`.
 */
export async function selectSecretStore(
	platform: NodeJS.Platform,
	fileDirectory: string,
	run: CommandRunner,
): Promise<SecretStore> {
	if (platform === "darwin") return new KeychainSecretStore(run);
	const probe = await run("/bin/sh", ["-c", "command -v secret-tool"], {
		timeoutMs: 1_000,
	});
	return probe.code === 0
		? new SecretToolStore(run)
		: new FileSecretStore(fileDirectory);
}
