import { chmod, lstat, mkdir, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { MemoryStoreError } from "@memory-core/files";
import {
	type CommandRunner,
	FileSecretStore,
	KeychainSecretStore,
	SecretToolStore,
	selectSecretStore,
} from "@memory-core/secrets";
import { tempDir } from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** One recorded command call: program, arguments and standard input. */
interface Call {
	command: string;
	args: readonly string[];
	input: string | undefined;
}

/** Fake command runner that keeps one secret per account, like a keychain. */
function fakeRunner(): { run: CommandRunner; calls: Call[] } {
	const calls: Call[] = [];
	const store = new Map<string, string>();
	/** Answer each command like `security` or `secret-tool` would. */
	const run: CommandRunner = async (command, args, options) => {
		calls.push({ command, args, input: options?.input });
		if (command === "security" && args[0] === "-i") {
			const match = /-a (\S+) -w ([0-9a-f]+)/.exec(options?.input ?? "");
			if (match?.[1] && match[2]) store.set(match[1], match[2]);
			return { code: 0, stdout: "", stderr: "" };
		}
		const account = args[args.indexOf("-a") + 1] ?? args[args.length - 1] ?? "";
		if (args[0] === "find-generic-password" || args[0] === "lookup") {
			const value = store.get(account);
			return value === undefined
				? { code: 44, stdout: "", stderr: "" }
				: { code: 0, stdout: `${value}\n`, stderr: "" };
		}
		if (args[0] === "store") {
			store.set(account, Buffer.from(options?.input ?? "").toString("hex"));
			return { code: 0, stdout: "", stderr: "" };
		}
		if (args[0] === "delete-generic-password" || args[0] === "clear") {
			const existed = store.delete(account);
			return { code: existed ? 0 : 44, stdout: "", stderr: "" };
		}
		return { code: 1, stdout: "", stderr: "" };
	};
	return { run, calls };
}

/** Secret that holds quotes, spaces and a newline, to test escaping. */
const SECRET = '{"access_token":"a b","refresh_token":"c\\nd"}';

describe("KeychainSecretStore", () => {
	it("stores, reads and deletes without a secret in any argument", async () => {
		const { run, calls } = fakeRunner();
		const store = new KeychainSecretStore(run);
		await store.set("binding1", SECRET);
		expect(await store.get("binding1")).toBe(SECRET);
		expect(await store.delete("binding1")).toBe(true);
		expect(await store.get("binding1")).toBeUndefined();
		expect(await store.delete("binding1")).toBe(false);
		const hex = Buffer.from(SECRET, "utf8").toString("hex");
		expect(calls.some((call) => call.input?.includes(hex))).toBe(true);
		for (const call of calls) {
			const argv = call.args.join(" ");
			expect(argv).not.toContain(SECRET);
			expect(argv).not.toContain(hex);
			expect(argv).not.toContain(hex.slice(0, 16));
			expect(argv).not.toContain("access_token");
		}
	});
});

describe("SecretToolStore", () => {
	it("passes the secret through standard input only", async () => {
		const { run, calls } = fakeRunner();
		const store = new SecretToolStore(run);
		await store.set("binding1", SECRET);
		expect(calls[0]?.input).toBe(SECRET);
		expect(calls[0]?.args.join(" ")).not.toContain("access_token");
	});
});

describe("FileSecretStore", () => {
	it("keeps each secret in a 0600 file inside a 0700 directory", async () => {
		const directory = join(await tempDir(), "secrets");
		const store = new FileSecretStore(directory);
		await store.set("binding1", SECRET);
		expect(await store.get("binding1")).toBe(SECRET);
		expect((await stat(directory)).mode & 0o777).toBe(0o700);
		expect((await stat(join(directory, "binding1.secret"))).mode & 0o777).toBe(
			0o600,
		);
		expect(await store.delete("binding1")).toBe(true);
		expect(await store.get("binding1")).toBeUndefined();
	});

	it("refuses an account name that is not a plain identifier", async () => {
		const store = new FileSecretStore(join(await tempDir(), "secrets"));
		await expect(store.set("../escape", SECRET)).rejects.toThrow();
	});
});

describe("selectSecretStore", () => {
	it("uses the keychain on macOS and secret-tool or a file on Linux", async () => {
		const directory = await tempDir();
		const { run } = fakeRunner();
		expect(await selectSecretStore("darwin", directory, run)).toBeInstanceOf(
			KeychainSecretStore,
		);
		/** Runner on which `command -v secret-tool` succeeds. */
		const withTool: CommandRunner = async () => ({
			code: 0,
			stdout: "",
			stderr: "",
		});
		expect(
			await selectSecretStore("linux", directory, withTool),
		).toBeInstanceOf(SecretToolStore);
		/** Runner on which `secret-tool` is missing. */
		const withoutTool: CommandRunner = async () => ({
			code: 127,
			stdout: "",
			stderr: "",
		});
		expect(
			await selectSecretStore("linux", directory, withoutTool),
		).toBeInstanceOf(FileSecretStore);
	});
});

describe("selectSecretStore with the file store opt-in", () => {
	/** Runner that fails the test when the selection runs any command. */
	const noCommand: CommandRunner = async () => {
		throw new Error("The file store opt-in must not run a command.");
	};

	it("uses the file store on macOS when the opt-in and the memory home are both set", async () => {
		const home = await tempDir();
		const directory = join(home, "state", "secrets");
		const store = await selectSecretStore("darwin", directory, noCommand, {
			VAULTWIRE_MEMORY_SECRET_STORE: "file",
			VAULTWIRE_MEMORY_HOME: home,
		});
		expect(store).toBeInstanceOf(FileSecretStore);
		await store.set("binding1", SECRET);
		expect((await stat(join(directory, "binding1.secret"))).mode & 0o777).toBe(
			0o600,
		);
	});

	it("keeps the keychain on macOS when the opt-in is absent", async () => {
		const { run } = fakeRunner();
		expect(
			await selectSecretStore("darwin", await tempDir(), run, {
				VAULTWIRE_MEMORY_HOME: await tempDir(),
			}),
		).toBeInstanceOf(KeychainSecretStore);
	});

	it("refuses the opt-in without a memory home", async () => {
		await expect(
			selectSecretStore("darwin", await tempDir(), noCommand, {
				VAULTWIRE_MEMORY_SECRET_STORE: "file",
			}),
		).rejects.toThrow(MemoryStoreError);
	});

	it("refuses an unknown store name", async () => {
		const home = await tempDir();
		await expect(
			selectSecretStore("linux", join(home, "state", "secrets"), noCommand, {
				VAULTWIRE_MEMORY_SECRET_STORE: "keychain",
				VAULTWIRE_MEMORY_HOME: home,
			}),
		).rejects.toThrow(MemoryStoreError);
	});

	it("refuses a store folder outside the memory home", async () => {
		await expect(
			selectSecretStore("darwin", join(await tempDir(), "secrets"), noCommand, {
				VAULTWIRE_MEMORY_SECRET_STORE: "file",
				VAULTWIRE_MEMORY_HOME: await tempDir(),
			}),
		).rejects.toThrow(MemoryStoreError);
	});

	it("refuses a symbolic link on the path of the store folder", async () => {
		const home = await tempDir();
		const target = await tempDir();
		await symlink(target, join(home, "state"));
		await expect(
			selectSecretStore("darwin", join(home, "state", "secrets"), noCommand, {
				VAULTWIRE_MEMORY_SECRET_STORE: "file",
				VAULTWIRE_MEMORY_HOME: home,
			}),
		).rejects.toThrow(MemoryStoreError);
	});

	it("refuses a memory home that is a symbolic link", async () => {
		const parent = await tempDir();
		const home = join(parent, "home");
		await symlink(await tempDir(), home);
		await expect(
			selectSecretStore("darwin", join(home, "state", "secrets"), noCommand, {
				VAULTWIRE_MEMORY_SECRET_STORE: "file",
				VAULTWIRE_MEMORY_HOME: home,
			}),
		).rejects.toThrow(MemoryStoreError);
	});

	it("refuses a folder on the path that other users can write", async () => {
		for (const mode of [0o770, 0o707]) {
			const home = await tempDir();
			const state = join(home, "state");
			await mkdir(join(state, "secrets"), { recursive: true });
			await chmod(state, mode);
			await expect(
				selectSecretStore("darwin", join(state, "secrets"), noCommand, {
					VAULTWIRE_MEMORY_SECRET_STORE: "file",
					VAULTWIRE_MEMORY_HOME: home,
				}),
			).rejects.toThrow(MemoryStoreError);
		}
	});

	it("refuses a folder on the path that another user owns", async () => {
		const home = await tempDir();
		const secrets = join(home, "state", "secrets");
		const env = {
			VAULTWIRE_MEMORY_SECRET_STORE: "file",
			VAULTWIRE_MEMORY_HOME: home,
		};
		const owner = (await lstat(home)).uid;
		await expect(
			selectSecretStore("darwin", secrets, noCommand, env, owner + 1),
		).rejects.toThrow(MemoryStoreError);
		await expect(
			selectSecretStore("darwin", secrets, noCommand, env, owner),
		).resolves.toBeDefined();
	});
});
