/**
 * The side-effect boundary of the memory adapter: directories, secret store, network, clocks,
 * randomness and browser launch. Host wrappers build one runtime with {@link defaultRuntime}.
 * Tests pass fakes, so no test touches the user's real stores or network.
 * @packageDocumentation
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
	type CommandRunner,
	runCommand,
	type SecretStore,
	selectSecretStore,
} from "@memory-core/secrets";

/** Per-user directories of the adapter. Both are outside every checkout and the vault. */
export interface MemoryDirectories {
	/** Configuration: service origin, installation ID and repository bindings. */
	config: string;
	/** State: sessions, staged candidates, unresolved items and pending revocations. */
	state: string;
}

/** Side effects that every memory operation receives. */
export interface MemoryRuntime {
	/** Per-user directories. */
	directories: MemoryDirectories;
	/** Store of grant tokens, keyed by binding ID. */
	secrets: SecretStore;
	/** HTTP client. */
	fetch: typeof fetch;
	/** Wall clock in Unix milliseconds, for token expiry and UUIDv7 keys. */
	now: () => number;
	/** Cryptographic random bytes. */
	random: (size: number) => Uint8Array;
	/** Open one URL in the user's browser. */
	openBrowser: (url: string) => Promise<void>;
	/** Monotonic milliseconds since process start. Defaults to `performance.now`. */
	monotonic?: () => number;
}

/**
 * Resolve the per-user directories. `VAULTWIRE_MEMORY_HOME` puts both under one folder, for a
 * container secret mount. macOS uses `~/Library/Application Support/vaultwire-memory`.
 * Other systems use `XDG_CONFIG_HOME` and `XDG_STATE_HOME` with their standard defaults.
 */
export function resolveMemoryDirectories(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	home: string = homedir(),
): MemoryDirectories {
	const override = env.VAULTWIRE_MEMORY_HOME;
	if (override)
		return { config: join(override, "config"), state: join(override, "state") };
	if (platform === "darwin") {
		const base = join(
			home,
			"Library",
			"Application Support",
			"vaultwire-memory",
		);
		return { config: join(base, "config"), state: join(base, "state") };
	}
	return {
		config: join(
			env.XDG_CONFIG_HOME || join(home, ".config"),
			"vaultwire-memory",
		),
		state: join(
			env.XDG_STATE_HOME || join(home, ".local", "state"),
			"vaultwire-memory",
		),
	};
}

/**
 * Open `url` with the system opener (`open` on macOS, `xdg-open` elsewhere). The URL is one
 * argument, never shell text. A missing opener fails silently, because the enroll command also
 * prints the URL.
 */
function openWithSystem(url: string): Promise<void> {
	const opener = process.platform === "darwin" ? "open" : "xdg-open";
	return new Promise((resolve) => {
		const child = spawn(opener, [url], { stdio: "ignore", detached: true });
		child.on("error", () => resolve());
		child.unref();
		resolve();
	});
}

/**
 * Build the production runtime: real directories, the platform secret store, global `fetch`,
 * the system clock, `crypto.randomBytes` and the system browser opener.
 *
 * @param run - Command runner for the secret store. Defaults to the real one.
 */
export async function defaultRuntime(
	run: CommandRunner = runCommand,
): Promise<MemoryRuntime> {
	const directories = resolveMemoryDirectories();
	return {
		directories,
		secrets: await selectSecretStore(
			process.platform,
			join(directories.state, "secrets"),
			run,
		),
		fetch: globalThis.fetch,
		now: () => Date.now(),
		random: (size) => new Uint8Array(randomBytes(size)),
		openBrowser: openWithSystem,
		monotonic: () => performance.now(),
	};
}
