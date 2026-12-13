import { stat } from "node:fs/promises";
import { join } from "node:path";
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
