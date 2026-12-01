import type { DevicePrecondition, PendingOperation } from "@vaultwire/protocol";
import type { Vault } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { ObsidianTextVault } from "../src/infrastructure/text-vault";
import { CoexistenceEffectFence } from "../src/sync/coexistence-effect-fence";
import { DesktopSyncController } from "../src/sync/desktop-sync";
import {
	DeviceJournal,
	type DeviceJournalStorage,
} from "../src/sync/device-journal";
import type { SettingsSyncPolicy } from "../src/sync/enrollment-scope";
import {
	PublicationController,
	type PublicationEvent,
	PublicationEventAuthority,
	type PublicationRead,
	type PublicationReceipt,
	type PublicationRemote,
} from "../src/sync/publication";
import {
	ReconciliationController,
	type ReconciliationRemote,
} from "../src/sync/reconciliation";
import {
	SyncTransportError,
	UnsupportedRemoteTextError,
} from "../src/sync/remote-text";
import { TextApplyEngine, type TextVault } from "../src/sync/text-apply";
import {
	createAc30CaseScripts,
	createCaseScript,
	safeCaseResult,
} from "../tools/desktop-acceptance";

const epoch = "a".repeat(32);

/** Keeps validated journal state and immutable payload bytes across controller restarts. */
class MemoryStorage implements DeviceJournalStorage {
	state: unknown = null;
	payloads = new Map<string, Uint8Array>();
	/** Pauses the next durable state write for lifecycle interleaving tests. */
	beforeWriteState: (() => Promise<void>) | null = null;
	/** Returns the last complete JSON-compatible device state. */
	async readState(): Promise<unknown> {
		return this.state;
	}
	/** Stores a defensive full-document copy for verified journal writes. */
	async writeState(state: unknown): Promise<void> {
		await this.beforeWriteState?.();
		this.state = structuredClone(state);
	}
	/** Reads exact saved payload bytes or reports a missing immutable reference. */
	async readPayload(path: string): Promise<Uint8Array> {
		const bytes = this.payloads.get(path);
		if (!bytes) throw new Error("missing payload");
		return bytes.slice();
	}
	/** Stores a defensive copy without changing the caller's byte buffer. */
	async writePayload(path: string, bytes: Uint8Array): Promise<void> {
		this.payloads.set(path, bytes.slice());
	}
}

/** Models guarded text operations and confirmed files without Obsidian host types. */
class MemoryVault implements TextVault {
	readonly files = new Map<string, string>();
	readonly binaryFiles = new Map<string, Uint8Array>();
	readonly unavailable = new Set<string>();
	readonly binaryReads: string[] = [];
	readonly binaryReadTextDisabled = new Set<string>();
	readonly binaryCreates: string[] = [];
	readonly binaryTrashes: string[] = [];
	readonly sizeOverrides = new Map<string, number>();
	/** Records host create attempts to prove disposal blocks new file effects. */
	readonly creates: Array<{ path: string; text: string }> = [];
	/** Records trash attempts so lifecycle tests can reject new destructive effects. */
	readonly trashes: Array<{ path: string; expected: string }> = [];
	/** Pauses parent preparation before a restore create checks event admission. */
	beforeCreatePreparation: ((path: string) => Promise<void>) | null = null;
	/** Pauses an already-admitted host create to test its non-cancellable outcome. */
	beforeCreateEffect: ((path: string) => Promise<void>) | null = null;
	/** Pauses parent preparation before a binary restore checks event admission. */
	beforeBinaryCreatePreparation: ((path: string) => Promise<void>) | null =
		null;
	/** Pauses an already-admitted binary host create to test its outcome. */
	beforeBinaryCreateEffect: ((path: string) => Promise<void>) | null = null;
	/** Signals the start of one host create after its admission check. */
	onCreateEffectStarted: ((path: string) => void) | null = null;
	/** Signals the start of one binary host create after its admission check. */
	onBinaryCreateEffectStarted: ((path: string) => void) | null = null;
	/** Pauses one vault read to test disposal between observation and a later effect. */
	beforeRead: ((path: string) => Promise<void>) | null = null;
	afterTrash: (() => void) | null = null;
	/** Reports placeholder state without reading path bytes. */
	async isUnavailable(path: string): Promise<boolean> {
		return this.unavailable.has(path);
	}
	/** Returns exact current text or null for an absent path. */
	async read(path: string): Promise<string | null> {
		const beforeRead = this.beforeRead;
		if (beforeRead) {
			this.beforeRead = null;
			await beforeRead(path);
		}
		return this.files.get(path) ?? null;
	}
	/** Returns all current paths for startup scan and collision checks. */
	async list(): Promise<string[]> {
		return [...this.files.keys(), ...this.binaryFiles.keys()];
	}
	/** Reads exact current bytes from binary fixtures or UTF-8 text fixtures. */
	async readBinary(path: string): Promise<Uint8Array | null> {
		this.binaryReads.push(path);
		const bytes = this.binaryFiles.get(path);
		if (bytes) return bytes.slice();
		if (this.binaryReadTextDisabled.has(path)) return null;
		const text = this.files.get(path);
		return text === undefined ? null : new TextEncoder().encode(text);
	}
	/** Creates exact bytes only after preparation and a current admission check. */
	async createBinary(
		path: string,
		bytes: Uint8Array,
		_onSettingsRace?: (observed: Uint8Array | null) => Promise<void>,
		canCreate?: () => boolean,
	): Promise<boolean> {
		await this.beforeBinaryCreatePreparation?.(path);
		if (canCreate && !canCreate()) return false;
		this.onBinaryCreateEffectStarted?.(path);
		await this.beforeBinaryCreateEffect?.(path);
		this.binaryCreates.push(path);
		if (this.files.has(path) || this.binaryFiles.has(path)) return false;
		this.binaryFiles.set(path, bytes.slice());
		return true;
	}
	/** Replaces exact bytes at a current binary path. */
	async modifyBinary(path: string, bytes: Uint8Array): Promise<boolean> {
		if (!this.binaryFiles.has(path)) return false;
		this.binaryFiles.set(path, bytes.slice());
		return true;
	}
	/** Trashes binary bytes only when they still match the exact observed buffer. */
	async trashBinary(path: string, expected: Uint8Array): Promise<boolean> {
		this.binaryTrashes.push(path);
		const current = this.binaryFiles.get(path);
		if (
			!current ||
			current.byteLength !== expected.byteLength ||
			!current.every((byte, index) => byte === expected[index])
		)
			return false;
		this.binaryFiles.delete(path);
		return true;
	}
	/** Measures current UTF-8 text bytes or returns null for an absent path. */
	async size(path: string): Promise<number | null> {
		const override = this.sizeOverrides.get(path);
		if (override !== undefined) return override;
		const text = this.files.get(path);
		return text !== undefined
			? new TextEncoder().encode(text).byteLength
			: (this.binaryFiles.get(path)?.byteLength ?? null);
	}
	/** Replaces bytes only when the current value equals the observed value. */
	async process(
		path: string,
		expected: string | null,
		next: string,
	): Promise<boolean> {
		if ((this.files.get(path) ?? null) !== expected) return false;
		this.files.set(path, next);
		return true;
	}
	/** Creates text only after preparation and a current admission check. */
	async create(
		path: string,
		text: string,
		canCreate?: () => boolean,
	): Promise<boolean> {
		await this.beforeCreatePreparation?.(path);
		if (canCreate && !canCreate()) return false;
		this.onCreateEffectStarted?.(path);
		await this.beforeCreateEffect?.(path);
		this.creates.push({ path, text });
		if (this.files.has(path) || this.binaryFiles.has(path)) return false;
		this.files.set(path, text);
		return true;
	}
	/** Removes only the exact observed value from the test vault. */
	async trash(path: string, expected: string): Promise<boolean> {
		this.trashes.push({ path, expected });
		if (this.files.get(path) !== expected) return false;
		this.files.delete(path);
		this.afterTrash?.();
		return true;
	}
	/** Moves only an exact source value into an absent destination. */
	async rename(from: string, to: string, expected: string): Promise<boolean> {
		if (this.files.get(from) !== expected || this.files.has(to)) return false;
		this.files.set(to, expected);
		this.files.delete(from);
		return true;
	}
}

/** Records immutable remote requests and lets tests provide authoritative outcomes. */
class MemoryRemote implements PublicationRemote {
	readonly writes: Array<{
		path: string;
		text: string;
		precondition: DevicePrecondition;
		key: string;
	}> = [];
	readonly deletes: Array<{
		path: string;
		precondition: DevicePrecondition;
		key: string;
	}> = [];
	/** Records conditional rename attempts for stale-event assertions. */
	readonly renames: Array<{
		path: string;
		to: string;
		precondition: DevicePrecondition;
		key: string;
	}> = [];
	private revision = 0;
	readBlobAuthority: PublicationRemote["readBlobAuthority"] = undefined;
	failure: unknown = null;
	beforeReceipt: (() => Promise<void>) | null = null;
	receiptHashOverride: string | null = null;
	receiptSizeOverride: number | null = null;
	/** Returns a revision-pinned fixture for startup restoration. */
	async readAuthority(
		_path: string,
		requestEpoch: string,
		rev: number,
	): Promise<PublicationRead> {
		return {
			deleted: false,
			text: "remote exact bytes",
			epoch: requestEpoch,
			rev,
			hash: "b".repeat(64),
		};
	}
	/** Fails tests that unexpectedly need an unpinned authority read. */
	async readCurrentAuthority(_path: string): Promise<PublicationRead> {
		throw new Error("Unexpected current read");
	}
	/** Records immutable blob bytes and returns their exact receipt identity. */
	async putBlob(
		path: string,
		bytes: Uint8Array,
		hash: string,
		precondition: DevicePrecondition,
		key: string,
		_epoch: string,
	): Promise<PublicationReceipt> {
		this.blobWrites.push({ path, bytes: bytes.slice(), precondition, key });
		this.revision += 1;
		return {
			status: 201,
			path,
			etag: `"${epoch}.${this.revision}"`,
			seq: this.revision + 7,
			size: bytes.byteLength,
			hash,
			deleted: false,
		};
	}
	readonly blobWrites: Array<{
		path: string;
		bytes: Uint8Array;
		precondition: DevicePrecondition;
		key: string;
	}> = [];
	/** Records immutable put identity and returns a valid next-revision receipt. */
	async put(
		path: string,
		text: string,
		precondition: DevicePrecondition,
		key: string,
		_epoch: string,
	): Promise<PublicationReceipt> {
		this.writes.push({ path, text, precondition, key });
		if (this.failure) {
			const error = this.failure;
			this.failure = null;
			throw error;
		}
		await this.beforeReceipt?.();
		this.revision += 1;
		return {
			status: 201,
			path,
			etag: `"${epoch}.${this.revision}"`,
			seq: this.revision + 7,
			size:
				this.receiptSizeOverride ?? new TextEncoder().encode(text).byteLength,
			hash: this.receiptHashOverride ?? (await digestText(text)),
			deleted: false,
		};
	}
	/** Records one exact source precondition and returns its next tombstone revision. */
	async delete(
		path: string,
		precondition: DevicePrecondition,
		key: string,
	): Promise<PublicationReceipt> {
		this.deletes.push({ path, precondition, key });
		if (this.failure) {
			const error = this.failure;
			this.failure = null;
			throw error;
		}
		const rev = precondition.kind === "match" ? precondition.rev + 1 : 2;
		return {
			status: 200,
			path,
			etag: `"${epoch}.${rev}"`,
			seq: 9,
			size: 0,
			hash: "",
			deleted: true,
		};
	}
	/** Returns destination metadata without inventing source revision authority. */
	async rename(
		path: string,
		to: string,
		precondition: DevicePrecondition,
		key: string,
	): Promise<PublicationReceipt> {
		this.renames.push({ path, to, precondition, key });
		return {
			status: 201,
			path: to,
			etag: `"${epoch}.2"`,
			seq: 9,
			size: 0,
			hash: "b".repeat(64),
			deleted: false,
		};
	}
}

/** Hashes exact test bytes with the publication SHA-256 identity. */
async function digestBytesForTest(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Hashes test text with the same raw UTF-8 rule used by the publication contract. */
async function digestText(text: string): Promise<string> {
	const result = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return [...new Uint8Array(result)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Binds guarded apply to the same journal, vault, and pinned publication reads. */
function createApplyEngine(
	journal: DeviceJournal,
	vault: TextVault,
	remote: PublicationRemote,
	settingsPolicy?: SettingsSyncPolicy,
): TextApplyEngine {
	return new TextApplyEngine(
		journal,
		vault,
		{
			/** Reads only the exact revision that the guarded apply accepts. */
			async read(path, requestEpoch, rev) {
				const authority = await remote.readAuthority(path, requestEpoch, rev);
				expect(authority.epoch).toBe(requestEpoch);
				expect(authority.rev).toBe(rev);
				return authority.deleted ? null : authority.text;
			},
		},
		{ deviceName: "Test Device", settingsPolicy },
	);
}

/** Opens the real journal and controller around in-memory effect ports. */
async function openController(
	storage = new MemoryStorage(),
	vault = new MemoryVault(),
	remote = new MemoryRemote(),
	now: () => number = () => 1_800_000_000_000,
	recoverPrecondition: () => Promise<void> = async () => {},
	settingsPolicy?: SettingsSyncPolicy,
) {
	const journal = await DeviceJournal.open(storage);
	await journal.resetEpoch(epoch);
	const controller = new PublicationController(journal, vault, remote, {
		applyEngine: createApplyEngine(journal, vault, remote, settingsPolicy),
		now,
		recoverPrecondition,
		settingsPolicy,
	});
	return { controller, journal, remote, storage, vault };
}

/** Binds the real publication and desktop controllers to deterministic test timers. */
function makePublicationDesktopController(
	publication: PublicationController,
	cycle: () => Promise<void>,
	timeouts: Array<() => void>,
	onCaptureEvent?: (event: PublicationEvent) => Promise<boolean>,
): DesktopSyncController {
	return new DesktopSyncController({
		cycle,
		onCaptureEvent,
		onEventReceived: (event, proof) =>
			publication.recordEventReceived(event, proof),
		onEventSettled: (event) => publication.settleEventReceived(event),
		onEvent: (event) => publication.observe(event),
		host: {
			setTimeout: (callback) => {
				timeouts.push(callback);
				return timeouts.length;
			},
			clearTimeout: () => undefined,
			setInterval: () => 1,
			clearInterval: () => undefined,
		},
	});
}

describe("PublicationController", () => {
	it("queues an offline edit under a mixed-case settings root through the host adapter", async () => {
		const path = ".ObSiDiAn/Plugins/tasks/data.json";
		const bytes = new Uint8Array([123, 255, 0, 125]);
		const files = new Map([[path, bytes]]);
		const folders = new Set([
			".ObSiDiAn",
			".ObSiDiAn/Plugins",
			".ObSiDiAn/Plugins/tasks",
		]);
		const adapter = {
			stat: async (target: string) => {
				const current = files.get(target);
				if (current)
					return { type: "file", mtime: 1, size: current.byteLength };
				return folders.has(target)
					? { type: "folder", mtime: 1, size: 0 }
					: null;
			},
			list: async (directory: string) => ({
				files: [...files.keys()].filter((item) =>
					item.startsWith(`${directory}/`),
				),
				folders: [...folders].filter((item) =>
					directory === ""
						? !item.includes("/")
						: item.startsWith(`${directory}/`),
				),
			}),
			readBinary: async (target: string) => {
				const value = files.get(target);
				if (!value) throw new Error("Adapter path is absent");
				return value.slice().buffer;
			},
		};
		const host = {
			adapter,
			getFiles: () => [],
			getAbstractFileByPath: () => null,
		};
		const policy: SettingsSyncPolicy = {
			enabled: true,
			appearance: false,
			core: false,
			communityPlugins: true,
		};
		const vault = new ObsidianTextVault(host as unknown as Vault, () => policy);
		let state: unknown = null;
		const payloads = new Map<string, Uint8Array>();
		const journal = await DeviceJournal.open({
			readState: async () => state,
			writeState: async (next) => {
				state = structuredClone(next);
			},
			readPayload: async (key) =>
				payloads.get(key)?.slice() ?? new Uint8Array(),
			writePayload: async (key, value) => {
				payloads.set(key, value.slice());
			},
		});
		await journal.resetEpoch(epoch);
		const applyEngine = new TextApplyEngine(
			journal,
			vault,
			{ read: async () => null },
			{ deviceName: "test", settingsPolicy: policy },
		);
		const remote: PublicationRemote = {
			/** Rejects remote revision reads because startup publication uses local fixtures. */
			async readAuthority() {
				throw new Error("Unexpected remote read");
			},
			/** Rejects current-state reads because this test only scans local edits. */
			async readCurrentAuthority() {
				throw new Error("Unexpected remote read");
			},
			/** Rejects text mutations because the fixture contains a binary settings file. */
			async put() {
				throw new Error("Unexpected remote text put");
			},
			/** Rejects deletes because the fixture contains a live local settings file. */
			async delete() {
				throw new Error("Unexpected remote delete");
			},
			/** Rejects renames because the fixture contains no rename event. */
			async rename() {
				throw new Error("Unexpected remote rename");
			},
		};
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine,
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
			settingsPolicy: policy,
		});

		await controller.scan();

		const queued = journal
			.snapshot()
			.pending_ops.find(
				(operation: PendingOperation) => operation.path === path,
			);
		expect(queued).toMatchObject({ op: "put", path, state: "queued" });
		expect(
			await journal.readPayload(
				queued?.payload_ref ?? "",
				queued?.payload_hash ?? "",
			),
		).toEqual(bytes);
		controller.close();
		journal.close();
	});

	it("moves a queued unsent create to the destination path without remote rename", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("source.md", "new note");
		await controller.observe({ type: "create", path: "source.md" });
		vault.files.delete("source.md");
		vault.files.set("target.md", "new note");
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});

		expect(journal.snapshot().pending_ops).toHaveLength(1);
		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			op: "put",
			path: "target.md",
			state: "queued",
			precondition: { kind: "absent" },
		});
		const pending = journal.snapshot().pending_ops[0];
		expect(
			new TextDecoder().decode(
				await journal.readPayload(
					pending?.payload_ref ?? "",
					pending?.payload_hash ?? "",
				),
			),
		).toBe("new note");
		expect(journal.snapshot().attention).toEqual([]);
		await controller.flush();
		expect(remote.writes.map(({ path, text }) => ({ path, text }))).toEqual([
			{ path: "target.md", text: "new note" },
		]);
		expect(remote.deletes).toEqual([]);
		expect(remote.renames).toEqual([]);
		controller.close();
	});

	it("uses the observed destination tombstone precondition for an unsent create", async () => {
		const { controller, journal, vault } = await openController();
		await journal.setBase("target.md", { deleted: true, rev: 2 });
		vault.files.set("source.md", "new note");
		await controller.observe({ type: "create", path: "source.md" });
		vault.files.delete("source.md");
		vault.files.set("target.md", "new note");
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});

		expect(journal.snapshot().pending_ops).toMatchObject([
			{
				op: "put",
				path: "target.md",
				precondition: { kind: "match", epoch, rev: 2 },
			},
		]);
		expect(journal.snapshot().attention).toEqual([]);
		controller.close();
	});

	it("rejects relocation when a newer remote tombstone replaces the observed destination", async () => {
		const { controller, journal, remote, vault } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			() => 1_800_000_000_000,
			async () => {
				await journal.setBase("target.md", { deleted: true, rev: 4 });
			},
		);
		await journal.setBase("target.md", { deleted: true, rev: 2 });
		vault.files.set("source.md", "new note");
		await controller.observe({ type: "create", path: "source.md" });
		vault.files.delete("source.md");
		vault.files.set("target.md", "new note");
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		const attempted: DevicePrecondition[] = [];
		remote.put = async (_path, _text, precondition) => {
			attempted.push(precondition);
			throw new SyncTransportError(412, "precondition_failed");
		};
		await controller.flush();

		expect(attempted).toEqual([{ kind: "match", epoch, rev: 2 }]);
		expect(journal.snapshot().base["target.md"]).toMatchObject({
			deleted: true,
			rev: 4,
		});
		expect(journal.snapshot().attention).toContainEqual(
			expect.objectContaining({
				path: "target.md",
				reason: expect.any(String),
			}),
		);
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it.each([
		{ path: "assets/new.png", size: 8 },
		{ path: "notes/new.md", size: 1_000_001 },
	])(
		"preserves exact binary destination bytes for unsent relocation at $path",
		async ({ path, size }) => {
			const storage = new MemoryStorage();
			const vault = new MemoryVault();
			const { controller, journal } = await openController(storage, vault);
			const original = new Uint8Array(size).fill(0x61);
			original.set([0xff, 0xc3, 0x28, 0], size - 4);
			const source = path.replace("new", "source");
			vault.binaryFiles.set(source, original.slice());
			await controller.observe({ type: "create", path: source });
			vault.binaryFiles.delete(source);
			vault.binaryFiles.set(path, original.slice());
			const textReads: string[] = [];
			const read = vault.read.bind(vault);
			vault.read = async (readPath) => {
				textReads.push(readPath);
				const current = vault.binaryFiles.get(readPath);
				return current ? new TextDecoder().decode(current) : read(readPath);
			};
			await controller.observe({ type: "rename", path: source, to: path });
			const pending = journal.snapshot().pending_ops[0];
			expect(textReads).not.toContain(path);
			expect(journal.snapshot().attention).toEqual([]);
			controller.close();

			const reopened = await DeviceJournal.open(storage);
			const relocated = reopened.snapshot().pending_ops[0];
			expect(relocated).toMatchObject({ op: "put", path, state: "queued" });
			expect(
				await reopened.readPayload(
					relocated?.payload_ref ?? "",
					relocated?.payload_hash ?? "",
				),
			).toEqual(original);
			expect(relocated?.payload_hash).toBe(await digestBytesForTest(original));
			expect(pending?.key).toBe(relocated?.key);
		},
	);

	it("keeps source work when exact destination bytes are unavailable", async () => {
		const { controller, journal, vault } = await openController();
		const original = new Uint8Array([0xff, 0xc3, 0x28]);
		vault.binaryFiles.set("assets/source.png", original.slice());
		await controller.observe({ type: "create", path: "assets/source.png" });
		const queuedSource = structuredClone(journal.snapshot().pending_ops[0]);
		vault.binaryFiles.delete("assets/source.png");
		vault.binaryFiles.set("assets/target.png", original.slice());
		const readBinary = vault.readBinary.bind(vault);
		vault.readBinary = async (path) =>
			path === "assets/target.png" ? null : readBinary(path);
		await controller.observe({
			type: "rename",
			path: "assets/source.png",
			to: "assets/target.png",
		});

		expect(journal.snapshot().pending_ops[0]).toEqual(queuedSource);
		expect(journal.snapshot().attention).toEqual([]);
		controller.close();
	});

	it("keeps the newest destination edit after moving an unsent create", async () => {
		const { controller, journal, vault } = await openController();
		vault.files.set("source.md", "initial");
		await controller.observe({ type: "create", path: "source.md" });
		vault.files.delete("source.md");
		vault.files.set("target.md", "moved then edited");
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		await controller.observe({ type: "modify", path: "target.md" });

		const pending = journal.snapshot().pending_ops;
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({ op: "put", path: "target.md" });
		expect(
			await journal.readPayload(
				pending[0]?.payload_ref ?? "",
				pending[0]?.payload_hash ?? "",
			),
		).toEqual(new TextEncoder().encode("moved then edited"));
		controller.close();
	});

	it("follows repeated renames of one unsent create to the newest destination", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("first.md", "moving bytes");
		await controller.observe({ type: "create", path: "first.md" });
		vault.files.delete("first.md");
		vault.files.set("second.md", "moving bytes");
		await controller.observe({
			type: "rename",
			path: "first.md",
			to: "second.md",
		});
		vault.files.delete("second.md");
		vault.files.set("third.md", "moving bytes");
		await controller.observe({
			type: "rename",
			path: "second.md",
			to: "third.md",
		});

		expect(journal.snapshot().pending_ops).toMatchObject([
			{ op: "put", path: "third.md", state: "queued" },
		]);
		expect(journal.snapshot().attention).toEqual([]);
		await controller.flush();
		expect(remote.writes.map(({ path, text }) => ({ path, text }))).toEqual([
			{ path: "third.md", text: "moving bytes" },
		]);
		expect(remote.deletes).toEqual([]);
		expect(remote.renames).toEqual([]);
		controller.close();
	});

	it("retires a redundant source create when destination work already owns the bytes", async () => {
		const { controller, journal, vault } = await openController();
		vault.files.set("source.md", "source bytes");
		await controller.observe({ type: "create", path: "source.md" });
		vault.files.set("target.md", "destination bytes");
		await controller.observe({ type: "create", path: "target.md" });
		vault.files.delete("source.md");
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});

		expect(journal.snapshot().pending_ops).toHaveLength(1);
		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			op: "put",
			path: "target.md",
		});
		expect(
			await journal.readPayload(
				journal.snapshot().pending_ops[0]?.payload_ref ?? "",
				journal.snapshot().pending_ops[0]?.payload_hash ?? "",
			),
		).toEqual(new TextEncoder().encode("destination bytes"));
		controller.close();
	});

	it("moves an empty unsent create as valid destination content", async () => {
		const { controller, journal, vault, remote } = await openController();
		vault.files.set("Untitled.md", "");
		await controller.observe({ type: "create", path: "Untitled.md" });
		vault.files.delete("Untitled.md");
		vault.files.set("named.md", "");
		await controller.observe({
			type: "rename",
			path: "Untitled.md",
			to: "named.md",
		});

		expect(journal.snapshot().pending_ops).toMatchObject([
			{
				op: "put",
				path: "named.md",
				state: "queued",
				payload_hash: await digestText(""),
			},
		]);
		expect(journal.snapshot().attention).toEqual([]);
		expect(remote.deletes).toEqual([]);
		expect(remote.renames).toEqual([]);
		controller.close();
	});

	it("keeps a sent create identity and payload immutable after a local rename", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("source.md", "sent bytes");
		await controller.observe({ type: "create", path: "source.md" });
		remote.failure = new Error("response uncertain");
		await controller.flush();
		const sent = structuredClone(journal.snapshot().pending_ops[0]);
		vault.files.delete("source.md");
		vault.files.set("target.md", "sent bytes");
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});

		expect(journal.snapshot().pending_ops[0]).toEqual(sent);
		expect(
			await journal.readPayload(
				sent?.payload_ref ?? "",
				sent?.payload_hash ?? "",
			),
		).toEqual(new TextEncoder().encode("sent bytes"));
		expect(remote.deletes).toEqual([]);
		expect(remote.renames).toEqual([]);
		controller.close();
	});

	it("publishes first-enable settings as absent-precondition creates and holds disabled categories", async () => {
		const policy: SettingsSyncPolicy = {
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: false,
		};
		const { controller, journal, remote, vault } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			() => 1_800_000_000_000,
			async () => {},
			policy,
		);
		const path = ".ObSiDiAn/app.json";
		vault.binaryFiles.set(path, new Uint8Array([0, 255, 7]));
		await controller.scan();
		const queued = journal
			.snapshot()
			.pending_ops.find((item: PendingOperation) => item.path === path);
		expect(queued).toMatchObject({ op: "put", state: "queued", path });

		policy.core = false;
		await controller.flush();
		expect(remote.blobWrites).toHaveLength(0);
		expect(
			journal
				.snapshot()
				.pending_ops.find((item: PendingOperation) => item.path === path)
				?.state,
		).toBe("queued");

		policy.core = true;
		await controller.flush();
		expect(remote.blobWrites).toHaveLength(1);
		expect(remote.blobWrites[0]).toMatchObject({
			path,
			precondition: { kind: "absent" },
		});
		controller.close();
	});

	it("does not read or restore a missing settings base while its category is disabled", async () => {
		const policy: SettingsSyncPolicy = {
			enabled: false,
			appearance: true,
			core: true,
			communityPlugins: true,
		};
		const { controller, journal, remote, vault } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			undefined,
			async () => {},
			policy,
		);
		const readAuthority = vi.spyOn(remote, "readAuthority");
		const path = ".OBSIDIAN/app.json";
		await journal.setBase(path, {
			deleted: false,
			rev: 1,
			hash: await digestBytesForTest(new Uint8Array([1, 2])),
		});

		await controller.scan();

		expect(readAuthority).not.toHaveBeenCalled();
		expect(vault.creates).toEqual([]);
		expect(vault.binaryCreates).toEqual([]);
		controller.close();
	});

	it("retries only immutable sent work while scope hydration blocks queued work", async () => {
		let now = 1_800_000_000_000;
		const { controller, journal, vault, remote } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			() => now,
		);
		let fail = true;
		const put = remote.put.bind(remote);
		remote.put = async (...args) => {
			if (fail) throw new SyncTransportError(503, null, null, "2");
			return put(...args);
		};
		vault.files.set("sent.md", "sent bytes");
		await controller.scan();
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		if (sent?.state !== "sent") throw new Error("Expected immutable sent work");
		vault.files.set("queued.md", "queued bytes");
		await controller.scan();
		fail = false;
		now = sent.retry_at ?? now + 2_000;
		await controller.flush({ sentOnly: true });
		expect(remote.writes.map((write) => write.path)).toEqual(["sent.md"]);
		expect(journal.snapshot().pending_ops).toContainEqual(
			expect.objectContaining({ path: "queued.md", state: "queued" }),
		);
		controller.close();
	});

	it("retries a Worker overload refusal after its Retry-After without attention", async () => {
		const now = 1_800_000_000_000;
		const { controller, journal, vault, remote } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			() => now,
		);
		remote.put = async () => {
			throw new SyncTransportError(429, "admission_limited", null, "5");
		};
		vault.files.set("overloaded.md", "bytes");
		await controller.scan();
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		expect(sent).toMatchObject({
			path: "overloaded.md",
			state: "sent",
			attempts: 1,
			retry_at: now + 5_000,
		});
		expect(journal.snapshot().attention).toEqual([]);
		controller.close();
	});

	it("retains and retries an immutable blob after an interrupted upload", async () => {
		let now = 1_800_000_000_000;
		const { controller, journal, remote, vault } = await openController(
			undefined,
			undefined,
			undefined,
			() => now,
		);
		const path = "assets/interrupted-upload.png";
		const source = new Uint8Array([0, 1, 2, 255]);
		vault.binaryFiles.set(path, source.slice());
		const originalPut = remote.putBlob.bind(remote);
		let attempts = 0;
		let committedReceipt: PublicationReceipt | null = null;
		const attempted = new Map<string, Uint8Array>();
		remote.putBlob = async (
			target,
			bytes,
			hashValue,
			condition,
			key,
			requestEpoch,
		) => {
			attempts += 1;
			attempted.set(key, bytes.slice());
			if (attempts === 1) {
				committedReceipt = await originalPut(
					target,
					bytes,
					hashValue,
					condition,
					key,
					requestEpoch,
				);
				throw new Error("upload response aborted after commit");
			}
			if (committedReceipt) return committedReceipt;
			return originalPut(
				target,
				bytes,
				hashValue,
				condition,
				key,
				requestEpoch,
			);
		};

		await controller.scan();
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		expect(sent).toMatchObject({ state: "sent", path, attempts: 1 });
		const savedBytes = await journal.readPayload(
			sent?.payload_ref ?? "",
			sent?.payload_hash ?? "",
		);
		expect(savedBytes.byteLength).toBe(source.byteLength);
		expect(savedBytes.every((byte, index) => byte === source[index])).toBe(
			true,
		);
		const originalKey = sent?.key;
		now += 2_000;

		await controller.flush();

		expect(attempts).toBe(2);
		expect(remote.blobWrites).toHaveLength(1);
		expect(remote.blobWrites[0]?.key).toBe(originalKey);
		expect(remote.blobWrites[0]?.bytes.byteLength).toBe(savedBytes.byteLength);
		expect(
			remote.blobWrites[0]?.bytes.every(
				(byte, index) => byte === savedBytes[index],
			),
		).toBe(true);
		expect(attempted.size).toBe(1);
		expect(
			attempted
				.get(originalKey ?? "")
				?.every((byte, index) => byte === savedBytes[index]),
		).toBe(true);
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("retries sent non-UTF8 settings blobs after category disable with the original bytes", async () => {
		let now = 1_800_000_000_000;
		const policy: SettingsSyncPolicy = {
			enabled: true,
			appearance: true,
			core: true,
			communityPlugins: true,
		};
		const { controller, journal, remote, vault } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			() => now,
			async () => {},
			policy,
		);
		const path = ".obsidian/themes/Dark/theme.css";
		const bytes = new Uint8Array([0xff, 0x00, 0x80, 0x0a]);
		const attempts: Array<{ bytes: Uint8Array; key: string }> = [];
		const putBlob = remote.putBlob.bind(remote);
		remote.putBlob = async (
			target,
			payload,
			hash,
			precondition,
			key,
			requestEpoch,
		) => {
			attempts.push({ bytes: payload.slice(), key });
			if (attempts.length === 1)
				throw new SyncTransportError(503, null, null, "2");
			return putBlob(target, payload, hash, precondition, key, requestEpoch);
		};
		vault.binaryFiles.set(path, bytes.slice());
		await controller.scan();
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		if (!sent) throw new Error("Expected the settings blob to remain sent");
		policy.enabled = false;
		now = sent.retry_at ?? now + 2_000;

		await controller.flush();

		expect(attempts).toHaveLength(2);
		expect(attempts.map((attempt) => attempt.bytes)).toEqual([bytes, bytes]);
		expect(attempts[1]?.key).toBe(sent.key);
		expect(remote.writes).toEqual([]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("retains publication intent while origin proof remains unresolved", async () => {
		const { controller, journal, vault } = await openController();
		const path = "notes/pending-origin-proof.md";
		vault.files.set(path, "user bytes");
		/** Resolves after the publication queue settles so proof cannot block it. */
		let resolveProof: (isPlugin: boolean) => void = () => undefined;
		const proof = new Promise<boolean>((resolve) => {
			resolveProof = resolve;
		});
		let debounce: (() => void) | undefined;
		let debounceDelay: number | undefined;
		const lifecycle = new DesktopSyncController({
			cycle: async () => undefined,
			onEvent: (event) => controller.observe(event),
			host: {
				setTimeout: (callback, delay) => {
					debounce = callback;
					debounceDelay = delay;
					return 1;
				},
				clearTimeout: () => undefined,
				setInterval: () => 2,
				clearInterval: () => undefined,
			},
		});

		const admission = lifecycle.observe({ type: "modify", path }, proof);
		await Promise.resolve();
		expect(debounceDelay).toBe(2_000);
		await admission;
		debounce?.();
		await lifecycle.waitForIdle();
		expect(journal.snapshot().pending_ops).toMatchObject([
			{ path, state: "queued" },
		]);
		expect(lifecycle.isBusy).toBe(false);
		resolveProof(false);
		await admission;
		expect(lifecycle.isBusy).toBe(false);

		lifecycle.close();
		controller.close();
	});

	it("finishes one issued mutation but fences later sends after capture", async () => {
		const { controller, journal, remote, vault } = await openController();
		let blocked = false;
		Reflect.set(
			Reflect.get(controller, "options"),
			"isEffectBlocked",
			() => blocked,
		);
		vault.files.set("first.md", "first");
		vault.files.set("second.md", "second");
		await controller.scan();
		let markStarted: (() => void) | undefined;
		let releaseFirst: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const release = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const calls: string[] = [];
		const put = remote.put.bind(remote);
		remote.put = async (...args) => {
			calls.push(args[0]);
			if (args[0] === "first.md") {
				markStarted?.();
				await release;
			}
			return put(...args);
		};

		const flushing = controller.flush();
		await started;
		blocked = true;
		releaseFirst?.();
		await flushing;

		expect(calls).toEqual(["first.md"]);
		expect(journal.snapshot().pending_ops).toHaveLength(1);
		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			path: "second.md",
			state: "queued",
		});
	});

	it("clears prior DELETE metadata before a new attempt", async () => {
		const { journal, remote, vault } = await openController();
		const path = "oab-8.8/ac-04/shared.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 1,
			hash: await digestText("shared baseline"),
		});
		await journal.enqueue(
			{
				op: "delete",
				path,
				precondition: { kind: "match", epoch, rev: 1 },
			},
			new Uint8Array(),
		);
		remote.failure = new Error("request failed");
		const diagnostics: unknown[] = [];
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
			onDeleteResponseDiagnostic: (diagnostic) => {
				diagnostics.push(diagnostic);
			},
		});

		await controller.flush();

		expect(diagnostics).toEqual([null]);
		expect(journal.snapshot().pending_ops).toHaveLength(1);
		expect(journal.snapshot().pending_ops[0]?.state).toBe("sent");
	});

	it.each(
		[false, true].flatMap((changed) =>
			["assets/renamed.png", "notes/renamed.md"].map((to) => ({ changed, to })),
		),
	)(
		"keeps exact blob rename receipt recovery changed=$changed to=$to",
		async ({ changed, to }) => {
			const { controller, journal, vault, remote } = await openController();
			const source = to.endsWith(".md")
				? "notes/source.md"
				: "assets/source.png";
			const byteVault: TextVault = vault;
			byteVault.stat = async (path) => {
				const bytes = await vault.readBinary(path);
				return bytes ? { mtime: 1, size: bytes.byteLength } : null;
			};
			const original = new Uint8Array(to.endsWith(".md") ? 1_000_001 : 4).fill(
				0x61,
			);
			original.set([0xff, 0xc3, 0x28, 0]);
			const edited = original.slice();
			edited[3] = 9;
			const originalHash = await digestBytesForTest(original);
			const textReads: string[] = [];
			const read = vault.read.bind(vault);
			vault.read = async (path) => {
				textReads.push(path);
				const bytes = vault.binaryFiles.get(path);
				return bytes ? new TextDecoder().decode(bytes) : read(path);
			};
			vault.binaryFiles.set(to, original.slice());
			await journal.setBase(source, {
				deleted: false,
				rev: 1,
				hash: originalHash,
			});
			let queued: PendingOperation | undefined;
			remote.readCurrentAuthority = async (path) => {
				expect(path).toBe(source);
				return { deleted: true, text: null, epoch, rev: 2, hash: "" };
			};
			remote.rename = async (path, destination, precondition, key) => {
				remote.renames.push({ path, to: destination, precondition, key });
				if (changed) {
					vault.binaryFiles.set(to, edited.slice());
					queued = await journal.enqueue(
						{ op: "put", path: to, precondition: { kind: "absent" } },
						edited,
					);
				}
				return {
					status: 201,
					path: destination,
					etag: `"${epoch}.2"`,
					seq: 9,
					size: original.byteLength,
					hash: originalHash,
					deleted: false,
				};
			};
			remote.putBlob = async (path, bytes, _hash, precondition, key) => {
				remote.blobWrites.push({
					path,
					bytes: bytes.slice(),
					precondition,
					key,
				});
				throw new Error("hold immutable blob retry");
			};
			await controller.observe({ type: "rename", path: source, to });
			await controller.flush();
			await controller.flush();
			expect(textReads).not.toContain(to);
			expect(journal.snapshot().base[to]).toEqual({
				deleted: false,
				rev: 2,
				hash: originalHash,
			});
			expect(journal.snapshot().base[source]).toEqual({
				deleted: true,
				rev: 2,
			});
			expect(journal.snapshot().cursor).toBeNull();
			expect(journal.snapshot().attention).toEqual([]);
			if (changed) {
				expect(journal.snapshot().pending_ops).toHaveLength(1);
				const pending = journal.snapshot().pending_ops[0];
				expect(pending).toMatchObject({
					key: queued?.key,
					payload_hash: await digestBytesForTest(edited),
					precondition: { kind: "match", epoch, rev: 2 },
					state: "sent",
				});
				expect(
					await journal.readPayload(
						pending?.payload_ref ?? "",
						pending?.payload_hash ?? "",
					),
				).toEqual(edited);
				expect(remote.blobWrites).toEqual([
					{
						path: to,
						bytes: edited,
						precondition: { kind: "match", epoch, rev: 2 },
						key: queued?.key,
					},
				]);
			} else {
				expect(journal.snapshot().pending_ops).toEqual([]);
				expect(remote.blobWrites).toEqual([]);
			}
			controller.close();
		},
	);

	it.each(["assets/stale.png", "notes/stale.md"])(
		"queues current blob bytes for a stale rename event at %s",
		async (to) => {
			const { controller, journal, vault, remote } = await openController();
			const source = "notes/recreated-source.md";
			const bytes = new Uint8Array(to.endsWith(".md") ? 1_000_001 : 4).fill(
				0x61,
			);
			bytes.set([0xff, 0xc3, 0x28, 0]);
			vault.binaryFiles.set(to, bytes.slice());
			vault.files.set(source, "recreated source");
			await journal.setBase(source, {
				deleted: false,
				rev: 3,
				hash: await digestText("old source"),
			});
			const sourceBase = journal.snapshot().base[source];
			const textReads: string[] = [];
			const read = vault.read.bind(vault);
			vault.read = async (path) => {
				textReads.push(path);
				const binary = vault.binaryFiles.get(path);
				return binary ? new TextDecoder().decode(binary) : read(path);
			};
			await controller.observe({ type: "rename", path: source, to });
			const pending = journal.snapshot().pending_ops[0];
			expect(textReads).not.toContain(to);
			expect(journal.snapshot().pending_ops).toHaveLength(1);
			expect(pending).toMatchObject({
				op: "put",
				path: to,
				payload_hash: await digestBytesForTest(bytes),
				state: "queued",
				precondition: { kind: "absent" },
			});
			expect(
				await journal.readPayload(
					pending?.payload_ref ?? "",
					pending?.payload_hash ?? "",
				),
			).toEqual(bytes);
			expect(journal.snapshot().base[source]).toEqual(sourceBase);
			expect(vault.files.get(source)).toBe("recreated source");
			expect(remote.renames).toEqual([]);
			controller.close();
		},
	);

	it("sends a blob-like queued successor with its newer feed revision after a late receipt", async () => {
		const storage = new MemoryStorage();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		await journal.setCursor(epoch, 0);
		const vault = new MemoryVault();
		const versionText = new Map<number, string>();
		const receipts = new Map<string, PublicationReceipt>();
		const requests: Array<{
			key: string;
			precondition: DevicePrecondition;
			text: string;
		}> = [];
		let serverRev = 0;
		let serverText = "";
		let loseFirstResponse = true;
		const remote: PublicationRemote & ReconciliationRemote = {
			manifest: async () => ({
				epoch,
				head_seq: 2,
				next_page: null,
				entries: [],
			}),
			changes: async (_requestEpoch, since) => ({
				epoch,
				head_seq: 2,
				entries:
					since < 2
						? [
								{
									seq: 2,
									op: "put" as const,
									path: "note.md",
									etag: `"${epoch}.2"`,
									hash: await digestText("feed revision two"),
									origin: "other-device",
									at: 2,
								},
							]
						: [],
			}),
			createText: async () => {
				throw new Error("Unexpected enrollment create");
			},
			readAuthority: async (path, requestEpoch, rev) => {
				const text = versionText.get(rev);
				if (path !== "note.md" || !text)
					throw new Error("Unexpected pinned authority read");
				return {
					deleted: false,
					text,
					epoch: requestEpoch,
					rev,
					hash: await digestText(text),
				};
			},
			readCurrentAuthority: async () => {
				throw new Error("Unexpected current read");
			},
			put: async (path, text, precondition, key) => {
				requests.push({
					key,
					precondition: structuredClone(precondition),
					text,
				});
				const saved = receipts.get(key);
				if (saved) return saved;
				const matches =
					precondition.kind === "absent"
						? serverRev === 0
						: precondition.epoch === epoch && precondition.rev === serverRev;
				if (!matches) throw new SyncTransportError(412, "precondition_failed");
				serverRev += 1;
				serverText = text;
				versionText.set(serverRev, text);
				const receipt = {
					status: 201,
					path,
					etag: `"${epoch}.${serverRev}"`,
					seq: serverRev,
					size: new TextEncoder().encode(text).byteLength,
					hash: await digestText(text),
					deleted: false,
				};
				receipts.set(key, receipt);
				if (loseFirstResponse) {
					loseFirstResponse = false;
					throw new Error("Response lost after commit");
				}
				return receipt;
			},
			delete: async () => {
				throw new Error("Unexpected delete");
			},
			rename: async () => {
				throw new Error("Unexpected rename");
			},
		};
		const engine = createApplyEngine(journal, vault, remote);
		const reconciliation = new ReconciliationController(
			journal,
			engine,
			vault,
			remote,
		);
		let now = 1_800_000_000_000;
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: engine,
			now: () => now,
			recoverPrecondition: (operation) =>
				reconciliation.recoverPrecondition(operation),
		});

		vault.files.set("note.md", "first create");
		await controller.observe({ type: "create", path: "note.md" });
		await controller.flush();
		expect(serverRev).toBe(1);
		now += 3_000;
		await controller.flush();
		versionText.set(2, "feed revision two");
		serverRev = 2;
		serverText = "feed revision two";
		await reconciliation.replay();
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 2,
			hash: await digestText("feed revision two"),
		});
		vault.files.set("note.md", "later edit after feed revision two");
		await controller.observe({ type: "modify", path: "note.md" });
		await controller.flush();

		expect(requests.map((request) => request.precondition)).toEqual([
			{ kind: "absent" },
			{ kind: "absent" },
			{ kind: "match", epoch, rev: 2 },
		]);
		expect(serverRev).toBe(3);
		expect(serverText).toBe("later edit after feed revision two");
		expect(journal.snapshot().attention).toEqual([]);
	});

	it("sends a binary successor with the newer confirmed revision after a lost blob response", async () => {
		let now = 1_800_000_000_000;
		const { controller, journal, remote, vault } = await openController(
			new MemoryStorage(),
			new MemoryVault(),
			new MemoryRemote(),
			() => now,
		);
		const path = "notes/photo.png";
		const firstBytes = new Uint8Array([0, 255, 1]);
		const externalBytes = new Uint8Array([2, 254, 3]);
		const successorBytes = new Uint8Array([4, 253, 5]);
		const receipts = new Map<string, PublicationReceipt>();
		const requests: Array<{
			key: string;
			precondition: DevicePrecondition;
			bytes: Uint8Array;
		}> = [];
		let serverRev = 0;
		let serverBytes = new Uint8Array();
		let loseFirstResponse = true;
		remote.putBlob = async (requestPath, bytes, hash, precondition, key) => {
			requests.push({
				key,
				precondition: structuredClone(precondition),
				bytes: bytes.slice(),
			});
			const receipt = receipts.get(key);
			if (receipt) return receipt;
			const matches =
				precondition.kind === "absent"
					? serverRev === 0
					: precondition.epoch === epoch && precondition.rev === serverRev;
			if (!matches) throw new SyncTransportError(412, "precondition_failed");
			serverRev += 1;
			serverBytes = bytes.slice();
			const accepted = {
				status: 201,
				path: requestPath,
				etag: `"${epoch}.${serverRev}"`,
				seq: serverRev,
				size: bytes.byteLength,
				hash,
				deleted: false,
			};
			receipts.set(key, accepted);
			if (loseFirstResponse) {
				loseFirstResponse = false;
				throw new Error("Blob response lost after commit");
			}
			return accepted;
		};

		vault.binaryFiles.set(path, firstBytes);
		await controller.observe({ type: "create", path });
		await controller.flush();
		expect(serverRev).toBe(1);
		const first = journal.snapshot().pending_ops[0];
		if (!first) throw new Error("Expected a sent blob operation");
		serverRev = 2;
		serverBytes = externalBytes.slice();
		await journal.setBase(path, {
			deleted: false,
			rev: 2,
			hash: await digestBytesForTest(externalBytes),
		});
		vault.binaryFiles.set(path, externalBytes.slice());
		await controller.observe({ type: "modify", path });
		now += 3_000;
		vault.binaryFiles.set(path, successorBytes.slice());
		await controller.observe({ type: "modify", path });
		await controller.flush();

		expect(requests.map((request) => request.precondition)).toEqual([
			{ kind: "absent" },
			{ kind: "absent" },
			{ kind: "match", epoch, rev: 2 },
		]);
		expect(requests[0]?.key).toBe(first.key);
		expect(requests[1]?.key).toBe(first.key);
		expect(requests[2]?.key).not.toBe(first.key);
		expect(requests[1]?.bytes).toEqual(firstBytes);
		expect(requests[2]?.bytes).toEqual(successorBytes);
		expect(serverRev).toBe(3);
		expect(serverBytes).toEqual(successorBytes);
		expect(journal.snapshot().attention).toEqual([]);
	});

	it.each([
		{
			name: "inline-to-blob",
			initial: "queued text",
			current: new Uint8Array(1_000_001).fill(0x61),
		},
		{
			name: "blob-to-inline",
			initial: new Uint8Array(1_000_001).fill(0x62),
			current: "\uFEFFfirst line\r\nsecond line\n",
		},
	])(
		"replaces queued $name payload with exact current bytes",
		async ({ initial, current }) => {
			const { controller, journal, remote, vault } = await openController();
			const path = "notes/change.md";
			if (typeof initial === "string") vault.files.set(path, initial);
			else vault.binaryFiles.set(path, initial);
			await controller.scan();
			const original = journal.snapshot().pending_ops[0];
			if (!original) throw new Error("Expected a queued payload");

			const binaryReadsBeforeRefresh = vault.binaryReads.length;
			if (typeof current === "string") {
				vault.files.set(path, current);
				vault.binaryFiles.set(path, new TextEncoder().encode(current));
			} else {
				vault.files.delete(path);
				vault.binaryFiles.set(path, current);
			}
			await controller.flush();

			const successor = journal.snapshot().pending_ops[0];
			expect(successor).toMatchObject({
				state: "queued",
				precondition: { kind: "absent" },
			});
			expect(successor?.key).not.toBe(original.key);
			expect(vault.binaryReads.length > binaryReadsBeforeRefresh).toBe(true);
			expect(
				await journal.readPayload(
					successor?.payload_ref ?? "",
					successor?.payload_hash ?? "",
				),
			).toEqual(
				typeof current === "string"
					? new TextEncoder().encode(current)
					: current,
			);
			expect(remote.writes).toEqual([]);
			expect(remote.blobWrites).toEqual([]);
			await controller.flush();
			if (typeof current === "string") {
				expect(remote.writes[0]?.text).toBe(current);
				expect(remote.writes[0]?.key).toBe(successor?.key);
			} else {
				expect(remote.blobWrites[0]?.bytes).toEqual(current);
				expect(remote.blobWrites[0]?.key).toBe(successor?.key);
			}
		},
	);

	it("rejects same-length malformed UTF-8 before queued inline send", async () => {
		const { controller, journal, remote, vault } = await openController();
		const path = "notes/invalid.md";
		vault.binaryFiles.set(path, new Uint8Array(1_000_001).fill(0x61));
		await controller.scan();
		const original = journal.snapshot().pending_ops[0];
		if (!original) throw new Error("Expected a queued blob payload");
		const malformed = new Uint8Array([0xed, 0xa0, 0x80]);
		vault.binaryFiles.set(path, malformed);
		vault.sizeOverrides.set(path, malformed.byteLength);
		vault.read = async () => "\uFFFD";

		await controller.flush();

		expect(remote.writes).toEqual([]);
		expect(remote.blobWrites).toEqual([]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().attention).toContainEqual(
			expect.objectContaining({
				path,
				reason: expect.any(String),
				operation: expect.objectContaining({
					key: original.key,
					state: "queued",
				}),
			}),
		);
		expect(vault.binaryFiles.get(path)).toEqual(malformed);
	});

	it("uses the confirmed current base for a queued size-transition successor", async () => {
		const { controller, journal, vault } = await openController();
		const path = "notes/base-change.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 2,
			hash: await digestText("older base"),
		});
		vault.files.set(path, "initial queued text");
		await controller.scan();
		const original = journal.snapshot().pending_ops[0];
		if (!original) throw new Error("Expected a queued text payload");
		await journal.setBase(path, {
			deleted: false,
			rev: 5,
			hash: await digestText("current confirmed base"),
		});
		const current = new Uint8Array(1_000_001).fill(0x63);
		vault.files.delete(path);
		vault.binaryFiles.set(path, current);

		await controller.flush();

		const successor = journal.snapshot().pending_ops[0];
		expect(original.precondition).toEqual({ kind: "match", epoch, rev: 2 });
		expect(successor).toMatchObject({
			state: "queued",
			precondition: { kind: "match", epoch, rev: 5 },
		});
		expect(successor?.key).not.toBe(original.key);
		expect(
			await journal.readPayload(
				successor?.payload_ref ?? "",
				successor?.payload_hash ?? "",
			),
		).toEqual(current);
	});

	it("stops queued files above 25 MB before reading their body", async () => {
		const { controller, journal, vault } = await openController();
		const path = "notes/large.md";
		const bodyReads: string[] = [];
		vault.files.set(path, "queued text");
		await controller.scan();
		vault.sizeOverrides.set(path, 25_000_001);
		vault.read = async (readPath) => {
			bodyReads.push(readPath);
			return "must not read";
		};
		const binaryRead = vault.readBinary.bind(vault);
		vault.readBinary = async (readPath) => {
			bodyReads.push(readPath);
			return binaryRead(readPath);
		};

		await controller.flush();

		expect(bodyReads).toEqual([]);
		expect(journal.snapshot().attention).toContainEqual(
			expect.objectContaining({ path }),
		);
	});

	it("publishes exact attachment bytes through an immutable journal payload", async () => {
		const { controller, journal, remote, vault } = await openController();
		const source = new Uint8Array([0, 255, 128]);
		vault.binaryFiles.set("notes/image.png", source.slice());
		await controller.scan();
		const queued = journal.snapshot().pending_ops[0];
		expect(queued?.state).toBe("queued");
		if (!queued) throw new Error("Expected a queued binary operation");
		await controller.flush();
		expect(remote.blobWrites).toHaveLength(1);
		expect(remote.blobWrites[0]?.bytes).toEqual(new Uint8Array([0, 255, 128]));
		expect(remote.blobWrites[0]?.key).toBe(queued.key);
		expect(journal.snapshot().base["notes/image.png"]?.deleted).toBe(false);
	});

	it("does not restore a startup-missing file when placeholder metadata marks it unavailable", async () => {
		const { controller, journal, remote, vault } = await openController();
		await journal.setBase("note.md", {
			deleted: false,
			rev: 1,
			hash: await digestText("remote note"),
		});
		vault.unavailable.add("note.md");
		await controller.scan();
		expect(vault.creates).toEqual([]);
		expect(remote.deletes).toEqual([]);
		expect(journal.snapshot().unavailable_paths).toContain("note.md");
	});

	it("does not create a startup restore when capture closes admission during its pinned read", async () => {
		const { controller, journal, remote, vault } = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		let markReadStarted: (() => void) | undefined;
		let releaseRead: (() => void) | undefined;
		const readStarted = new Promise<void>((resolve) => {
			markReadStarted = resolve;
		});
		const readGate = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		remote.readAuthority = async (_path, requestEpoch, rev) => {
			markReadStarted?.();
			await readGate;
			return {
				deleted: false,
				text: "remote exact bytes",
				epoch: requestEpoch,
				rev,
				hash: "b".repeat(64),
			};
		};
		const fence = new CoexistenceEffectFence(
			() => journal.snapshot().coexistence_confirmations.length > 0,
		);
		Reflect.set(Reflect.get(controller, "options"), "isEffectBlocked", () =>
			fence.isBlocked(),
		);
		const scan = controller.scan();
		await readStarted;
		await journal.captureCoexistenceEvent({ type: "delete", path }, 100);
		releaseRead?.();
		await scan;

		expect(vault.creates).toEqual([]);
		expect(vault.files.has(path)).toBe(false);
		expect(journal.snapshot().expected_writes).toEqual({});
	});

	it("does not restore startup content when a placeholder appears during its pinned read", async () => {
		const { controller, journal, remote, vault } = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		let markReadStarted: (() => void) | undefined;
		let releaseRead: (() => void) | undefined;
		const readStarted = new Promise<void>((resolve) => {
			markReadStarted = resolve;
		});
		const readGate = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		remote.readAuthority = async (_path, requestEpoch, rev) => {
			markReadStarted?.();
			await readGate;
			return {
				deleted: false,
				text: "remote exact bytes",
				epoch: requestEpoch,
				rev,
				hash: "b".repeat(64),
			};
		};
		const scan = controller.scan();
		await readStarted;
		vault.unavailable.add(path);
		releaseRead?.();
		await scan;

		expect(vault.creates).toEqual([]);
		expect(vault.files.has(path)).toBe(false);
		expect(journal.snapshot().expected_writes).toEqual({});
		expect(journal.snapshot().unavailable_paths).toContain(path);
	});

	it.each(["text", "binary"] as const)(
		"does not trash stale rename %s bytes after capture closes admission",
		async (kind) => {
			const { controller, journal, vault } = await openController();
			const path = "source.md";
			const destination = "destination.md";
			const content = "moved bytes";
			const sourceHash = await digestText(content);
			await journal.setBase(path, {
				deleted: false,
				rev: 2,
				hash: "c".repeat(64),
			});
			const operation = await journal.enqueue(
				{
					op: "rename",
					path,
					to: destination,
					precondition: { kind: "match", epoch, rev: 1 },
					source_hash: sourceHash,
				},
				new TextEncoder().encode(content),
			);
			let blocked = false;
			Reflect.set(
				Reflect.get(controller, "options"),
				"isEffectBlocked",
				() => blocked,
			);
			if (kind === "binary") {
				const bytes = new TextEncoder().encode(content);
				vault.binaryFiles.set(destination, bytes);
				const readBinary = vault.readBinary.bind(vault);
				let reads = 0;
				vault.readBinary = async (readPath) => {
					const result = await readBinary(readPath);
					if (readPath === destination && ++reads === 2) blocked = true;
					return result;
				};
			} else {
				vault.files.set(destination, content);
				vault.binaryReadTextDisabled.add(destination);
				vault.beforeRead = async (readPath) => {
					if (readPath === destination) blocked = true;
				};
			}
			const recover = Reflect.get(controller, "recoverStaleRename") as (
				item: typeof operation,
			) => Promise<boolean>;

			expect(await recover.call(controller, operation)).toBe(false);
			expect(vault.files.get(destination)).toBe(
				kind === "text" ? content : undefined,
			);
			expect(vault.binaryFiles.has(destination)).toBe(kind === "binary");
			expect(vault.trashes).toEqual([]);
			expect(vault.binaryTrashes).toEqual([]);
		},
	);

	it("restores a startup-missing file at the confirmed base without publishing a delete", async () => {
		const { controller, journal, remote, vault } = await openController();
		await journal.setBase("note.md", {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const reads: Array<{ path: string; epoch: string; rev: number }> = [];
		const recoveryRemote: PublicationRemote = {
			readAuthority: async (
				path: string,
				requestEpoch: string,
				rev: number,
			) => {
				reads.push({ path, epoch: requestEpoch, rev });
				return {
					deleted: false,
					text: "remote exact bytes",
					epoch: requestEpoch,
					rev,
					hash: "b".repeat(64),
				};
			},
			readCurrentAuthority: async () => {
				throw new Error("Unexpected current read");
			},
			put: remote.put.bind(remote),
			delete: remote.delete.bind(remote),
			rename: remote.rename.bind(remote),
		};
		const recovery = new PublicationController(journal, vault, recoveryRemote, {
			applyEngine: createApplyEngine(journal, vault, recoveryRemote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
		});

		await recovery.scan();

		expect(await vault.read("note.md")).toBe("remote exact bytes");
		expect(reads).toEqual([{ path: "note.md", epoch, rev: 6 }]);
		expect(remote.writes).toEqual([]);
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		expect(journal.snapshot().expected_writes).toEqual({});
		controller.close();
	});

	it("publishes a queued delete after an active cycle would restore the file", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const remoteState = new Map([[path, { epoch, rev: 6, deleted: false }]]);
		const deleteRemote = remote.delete.bind(remote);
		remote.delete = async (deletePath, precondition, key) => {
			const current = remoteState.get(deletePath);
			if (
				precondition.kind !== "match" ||
				!current ||
				current.epoch !== precondition.epoch ||
				current.rev !== precondition.rev
			)
				throw new Error("Delete precondition does not match fake remote state");
			const receipt = await deleteRemote(deletePath, precondition, key);
			remoteState.set(deletePath, {
				epoch: precondition.epoch,
				rev: precondition.rev + 1,
				deleted: true,
			});
			return receipt;
		};
		let releaseCycle!: () => void;
		let cycleStarted!: () => void;
		const cycleGate = new Promise<void>((resolve) => {
			releaseCycle = resolve;
		});
		const started = new Promise<void>((resolve) => {
			cycleStarted = resolve;
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			async () => {
				cycleStarted();
				await cycleGate;
				await publication.scan();
				await publication.flush();
			},
			timeouts,
		);

		const runningCycle = desktop.syncNow();
		await started;
		await desktop.observe({ type: "delete", path });
		releaseCycle();
		await runningCycle;
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(await vault.read(path)).toBeNull();
		expect(remote.deletes).toHaveLength(1);
		expect(remote.deletes[0]).toMatchObject({
			path,
			precondition: { kind: "match", epoch, rev: 6 },
		});
		expect(remoteState.get(path)).toEqual({ epoch, rev: 7, deleted: true });
		expect(journal.snapshot().attention).toEqual([]);
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: true,
			rev: 7,
		});
		desktop.close();
		publication.close();
	});

	it("admits an event-first delete before its following cycle scan", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
		);

		await desktop.observe({ type: "delete", path });
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(vault.files.has(path)).toBe(false);
		expect(remote.deletes).toEqual([]);
		expect(journal.snapshot().pending_ops).toMatchObject([
			{ op: "delete", path, precondition: { kind: "match", epoch, rev: 6 } },
		]);
		expect(journal.snapshot().attention).toEqual([]);
		desktop.close();
		publication.close();
	});

	it("preserves a recreated file when its delayed delete event drains", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
		);

		await desktop.observe({ type: "delete", path });
		vault.files.set(path, "new local file");
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(await vault.read(path)).toBe("new local file");
		expect(remote.deletes).toEqual([]);
		expect(journal.snapshot().pending_ops).toMatchObject([
			{ op: "put", path, precondition: { kind: "match", epoch, rev: 6 } },
		]);
		expect(journal.snapshot().attention).toMatchObject([
			{
				path,
				reason: "Live delete was superseded by newer local or remote state",
			},
		]);
		desktop.close();
		publication.close();
	});

	it("blocks a restore already waiting on pinned authority after a delete arrives", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		let finishRead!: (authority: PublicationRead) => void;
		let announceRead!: () => void;
		const readStarted = new Promise<void>((resolve) => {
			announceRead = resolve;
		});
		const readGate = new Promise<PublicationRead>((resolve) => {
			finishRead = resolve;
		});
		remote.readAuthority = async (_readPath, requestEpoch, rev) => {
			announceRead();
			const authority = await readGate;
			expect(authority.epoch).toBe(requestEpoch);
			expect(authority.rev).toBe(rev);
			return authority;
		};
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			async () => {
				await publication.scan();
				await publication.flush();
			},
			timeouts,
		);

		const runningCycle = desktop.syncNow();
		await readStarted;
		await desktop.observe({ type: "delete", path });
		finishRead({
			deleted: false,
			text: "remote exact bytes",
			epoch,
			rev: 6,
			hash: "b".repeat(64),
		});
		await runningCycle;

		expect(await vault.read(path)).toBeNull();
		timeouts[0]?.();
		await desktop.waitForIdle();
		expect(remote.deletes).toHaveLength(1);
		expect(remote.deletes[0]).toMatchObject({
			path,
			precondition: { kind: "match", epoch, rev: 6 },
		});
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: true,
			rev: 7,
		});
		desktop.close();
		publication.close();
	});

	it("preserves a same-byte recreation after a queued delete", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		const text = "remote exact bytes";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: await digestText(text),
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
		);

		await desktop.observe({ type: "delete", path });
		vault.files.set(path, text);
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(await vault.read(path)).toBe("remote exact bytes");
		expect(remote.deletes).toEqual([]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().expected_writes).toEqual({});
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: false,
			rev: 6,
		});
		expect(journal.snapshot().attention).toMatchObject([
			{
				path,
				reason: "Live delete was superseded by newer local or remote state",
			},
		]);
		desktop.close();
		publication.close();
	});

	it("does not apply a queued delete to a newer remote base", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
		);

		await desktop.observe({ type: "delete", path });
		await journal.setBase(path, {
			deleted: false,
			rev: 7,
			hash: "b".repeat(64),
		});
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(remote.deletes).toEqual([]);
		expect(await vault.read(path)).toBe("remote exact bytes");
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: false,
			rev: 7,
		});
		desktop.close();
		publication.close();
	});

	it("does not publish a plugin-origin delete event", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
		);

		await desktop.observe({ type: "delete", path }, Promise.resolve(true));
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(remote.deletes).toEqual([]);
		expect(await vault.read(path)).toBe("remote exact bytes");
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: false,
			rev: 6,
		});
		desktop.close();
		publication.close();
	});

	it("releases a delete fence when unload interrupts event capture", async () => {
		const { controller: publication, journal, vault } = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		let failCapture!: (error: Error) => void;
		let announceCapture!: () => void;
		const captureStarted = new Promise<void>((resolve) => {
			announceCapture = resolve;
		});
		const captureGate = new Promise<boolean>((_resolve, reject) => {
			failCapture = reject;
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
			async () => {
				announceCapture();
				return captureGate;
			},
		);

		const pendingObservation = desktop.observe({ type: "delete", path });
		await captureStarted;
		desktop.close();
		failCapture(new Error("capture stopped during unload"));
		await pendingObservation;
		await publication.scan();

		expect(await vault.read(path)).toBe("remote exact bytes");
		expect(journal.snapshot().expected_writes).toEqual({});
		publication.close();
	});

	it("keeps the event-time revision when composition replacement precedes drain", async () => {
		const journal = await DeviceJournal.open(new MemoryStorage());
		await journal.resetEpoch(epoch);
		const remote = new MemoryRemote();
		const vault = new MemoryVault();
		const eventAuthority = new PublicationEventAuthority(journal);
		const previous = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => undefined,
			eventAuthority,
		});
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		let current = previous;
		let drainTimer: (() => void) | undefined;
		const event: PublicationEvent = { type: "delete", path };
		const desktop = new DesktopSyncController({
			cycle: async () => undefined,
			onEventReceived: (received, proof) =>
				eventAuthority.record(received, proof),
			onEventSettled: (received) => eventAuthority.settle(received),
			onEvent: (received) => current.observe(received),
			host: {
				setTimeout: (callback) => {
					drainTimer = callback;
					return 1;
				},
				clearTimeout: () => undefined,
				setInterval: () => 1,
				clearInterval: () => undefined,
			},
		});

		await desktop.observe(event);
		const replacement = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => undefined,
			eventAuthority,
		});
		previous.close();
		await journal.setBase(path, {
			deleted: false,
			rev: 7,
			hash: "c".repeat(64),
		});
		current = replacement;
		drainTimer?.();
		await desktop.waitForIdle();

		expect(remote.deletes).toEqual([]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: false,
			rev: 7,
		});
		expect(journal.snapshot().expected_writes).toEqual({});
		desktop.close();
		replacement.close();
	});

	it.each([
		{ kind: "text", path: "notes/restore.md" },
		{ kind: "binary", path: "assets/restore.png" },
	] as const)(
		"blocks %s restore after parent preparation when a delete arrives",
		async ({ kind, path }) => {
			const {
				controller: publication,
				journal,
				remote,
				vault,
			} = await openController();
			const bytes = new Uint8Array([4, 5, 6]);
			const text = "remote exact bytes";
			const hash =
				kind === "text"
					? await digestText(text)
					: await digestBytesForTest(bytes);
			await journal.setBase(path, { deleted: false, rev: 6, hash });
			if (kind === "binary") {
				remote.readAuthority = async () => {
					throw new UnsupportedRemoteTextError(path);
				};
				remote.readBlobAuthority = async (_path, requestEpoch) => ({
					kind: "blob",
					bytes: bytes.slice(),
					epoch: requestEpoch,
					rev: 6,
					hash,
				});
			}
			let releaseParent!: () => void;
			let announceParent!: () => void;
			const parentStarted = new Promise<void>((resolve) => {
				announceParent = resolve;
			});
			const parentGate = new Promise<void>((resolve) => {
				releaseParent = resolve;
			});
			/** Holds adapter parent preparation until the test delivers the delete event. */
			const waitForParent = async () => {
				announceParent();
				await parentGate;
			};
			if (kind === "text") vault.beforeCreatePreparation = waitForParent;
			else vault.beforeBinaryCreatePreparation = waitForParent;
			const timeouts: Array<() => void> = [];
			const desktop = makePublicationDesktopController(
				publication,
				async () => {
					await publication.scan();
					await publication.flush();
				},
				timeouts,
			);

			const cycle = desktop.syncNow();
			await parentStarted;
			await desktop.observe({ type: "delete", path });
			releaseParent();
			await cycle;
			timeouts[0]?.();
			await desktop.waitForIdle();

			expect(
				kind === "text" ? await vault.read(path) : await vault.readBinary(path),
			).toBeNull();
			expect(vault.creates).toEqual([]);
			expect(vault.binaryCreates).toEqual([]);
			expect(remote.deletes).toMatchObject([
				{ path, precondition: { kind: "match", epoch, rev: 6 } },
			]);
			expect(journal.snapshot().base[path]).toMatchObject({
				deleted: true,
				rev: 7,
			});
			expect(journal.snapshot().expected_writes).toEqual({});
			desktop.close();
			publication.close();
		},
	);

	it.each([
		{ kind: "text", path: "notes/pending-create.md" },
		{ kind: "binary", path: "assets/pending-create.png" },
	] as const)(
		"preserves local bytes and remote revision when %s host create is pending",
		async ({ kind, path }) => {
			const {
				controller: publication,
				journal,
				remote,
				vault,
			} = await openController();
			const bytes = new Uint8Array([4, 5, 6]);
			const text = "remote exact bytes";
			const hash =
				kind === "text"
					? await digestText(text)
					: await digestBytesForTest(bytes);
			await journal.setBase(path, { deleted: false, rev: 6, hash });
			if (kind === "binary") {
				remote.readAuthority = async () => {
					throw new UnsupportedRemoteTextError(path);
				};
				remote.readBlobAuthority = async (_path, requestEpoch) => ({
					kind: "blob",
					bytes: bytes.slice(),
					epoch: requestEpoch,
					rev: 6,
					hash,
				});
			}
			let releaseCreate!: () => void;
			let announceCreate!: () => void;
			const createStarted = new Promise<void>((resolve) => {
				announceCreate = resolve;
			});
			const createGate = new Promise<void>((resolve) => {
				releaseCreate = resolve;
			});
			/** Holds an admitted host create until the test delivers the delete event. */
			const waitForCreate = async () => {
				announceCreate();
				await createGate;
			};
			if (kind === "text") {
				vault.onCreateEffectStarted = () => announceCreate();
				vault.beforeCreateEffect = waitForCreate;
			} else {
				vault.onBinaryCreateEffectStarted = () => announceCreate();
				vault.beforeBinaryCreateEffect = waitForCreate;
			}
			const timeouts: Array<() => void> = [];
			const desktop = makePublicationDesktopController(
				publication,
				async () => {
					await publication.scan();
					await publication.flush();
				},
				timeouts,
			);

			const cycle = desktop.syncNow();
			await createStarted;
			await desktop.observe({ type: "delete", path });
			releaseCreate();
			await cycle;
			timeouts[0]?.();
			await desktop.waitForIdle();

			if (kind === "text") expect(await vault.read(path)).toBe(text);
			else expect(await vault.readBinary(path)).toEqual(bytes);
			expect(remote.deletes).toEqual([]);
			expect(journal.snapshot().base[path]).toMatchObject({
				deleted: false,
				rev: 6,
			});
			expect(journal.snapshot().expected_writes).toEqual({});
			expect(journal.snapshot().attention).toMatchObject([
				{
					path,
					reason:
						"Live delete overlapped a pending restore. Local bytes and remote state were preserved.",
				},
			]);
			desktop.close();
			publication.close();
		},
	);

	it("stops waiting for plugin origin only after the drain subscribes to proof", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			() => publication.scan(),
			timeouts,
		);
		let announceProofWait!: () => void;
		const proofWaitStarted = new Promise<void>((resolve) => {
			announceProofWait = resolve;
		});
		const unresolvedProof = new Promise<boolean>(() => {});
		const nativeRace = Promise.race.bind(Promise);
		const raceSpy = vi.spyOn(Promise, "race").mockImplementation((values) => {
			announceProofWait();
			return nativeRace(values);
		});

		await desktop.observe({ type: "delete", path }, unresolvedProof);
		timeouts[0]?.();
		await proofWaitStarted;
		expect(raceSpy).toHaveBeenCalledOnce();
		raceSpy.mockRestore();
		desktop.close();
		await desktop.waitForIdle();
		await publication.scan();

		expect(remote.deletes).toEqual([]);
		expect(await vault.read(path)).toBe("remote exact bytes");
		expect(journal.snapshot().expected_writes).toEqual({});
		publication.close();
	});

	it("clears a failed in-flight restore before admitting its queued delete", async () => {
		const {
			controller: publication,
			journal,
			remote,
			vault,
		} = await openController();
		const path = "note.md";
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		const failure = new Error("fake pinned read failure");
		let failRead!: (error: Error) => void;
		let announceRead!: () => void;
		const readStarted = new Promise<void>((resolve) => {
			announceRead = resolve;
		});
		const readGate = new Promise<PublicationRead>((_resolve, reject) => {
			failRead = reject;
		});
		remote.readAuthority = async () => {
			announceRead();
			return readGate;
		};
		const timeouts: Array<() => void> = [];
		const desktop = makePublicationDesktopController(
			publication,
			async () => {
				await publication.scan();
				await publication.flush();
			},
			timeouts,
		);

		const runningCycle = desktop.syncNow();
		await readStarted;
		await desktop.observe({ type: "delete", path });
		failRead(failure);
		await expect(runningCycle).rejects.toBe(failure);
		timeouts[0]?.();
		await desktop.waitForIdle();

		expect(await vault.read(path)).toBeNull();
		expect(remote.deletes).toMatchObject([
			{ path, precondition: { kind: "match", epoch, rev: 6 } },
		]);
		expect(journal.snapshot().base[path]).toMatchObject({
			deleted: true,
			rev: 7,
		});
		desktop.close();
		publication.close();
	});

	it("restores text authority returned by the binary read fallback without a host event", async () => {
		const { journal, remote, vault } = await openController();
		const path = "assets/text-fallback.png";
		const text = "remote text fallback";
		const hash = await digestText(text);
		await journal.setBase(path, { deleted: false, rev: 2, hash });
		remote.readAuthority = async () => {
			throw new UnsupportedRemoteTextError(path);
		};
		remote.readBlobAuthority = async (_path, requestEpoch) => ({
			kind: "text",
			text,
			epoch: requestEpoch,
			rev: 3,
			hash,
		});
		const recovery = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
		});

		await recovery.scan();

		expect(await vault.read(path)).toBe(text);
		expect(journal.snapshot().expected_writes).toEqual({});
		expect(journal.snapshot().base[path]).toEqual({
			deleted: false,
			rev: 3,
			hash,
		});
	});

	it("does not confirm a startup restore after failed text readback", async () => {
		const { journal, remote, vault } = await openController();
		const path = "note.md";
		const originalRead = vault.read.bind(vault);
		await journal.setBase(path, {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		remote.readAuthority = async (_path, requestEpoch, rev) => ({
			deleted: false,
			text: "remote exact bytes",
			epoch: requestEpoch,
			rev,
			hash: "b".repeat(64),
		});
		vault.read = async (readPath) =>
			readPath === path ? "unverified readback" : originalRead(readPath);
		const recovery = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
		});

		await expect(recovery.scan()).rejects.toThrow(
			"Startup restore bytes were not confirmed",
		);

		expect(journal.snapshot().base[path]).toEqual({
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		expect(journal.snapshot().expected_writes).toEqual({});
	});

	it("recovers a plain delete rejected by a newer remote revision before recording attention", async () => {
		const storage = new MemoryStorage();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		await journal.setCursor(epoch, 0);
		const vault = new MemoryVault();
		const oldText = "confirmed revision one";
		const remoteText = "remote edit at revision two";
		const remoteHash = await digestText(remoteText);
		await journal.setBase("note.md", {
			deleted: false,
			rev: 1,
			hash: await digestText(oldText),
		});
		vault.files.set("note.md", oldText);
		const remote: PublicationRemote & ReconciliationRemote = {
			manifest: async () => ({
				epoch,
				head_seq: 2,
				next_page: null,
				entries: [],
			}),
			changes: async (_requestEpoch, since) => ({
				epoch,
				head_seq: 2,
				entries:
					since < 2
						? [
								{
									seq: 2,
									op: "put",
									path: "note.md",
									etag: `"${epoch}.2"`,
									hash: remoteHash,
									origin: "other-device",
									at: 2,
								},
							]
						: [],
			}),
			createText: async () => {
				throw new Error("Unexpected enrollment create");
			},
			readAuthority: async (_path, requestEpoch, rev) => ({
				deleted: false,
				text: remoteText,
				epoch: requestEpoch,
				rev,
				hash: remoteHash,
			}),
			readCurrentAuthority: async () => {
				throw new Error("Unexpected current authority read");
			},
			put: async () => {
				throw new Error("Unexpected put");
			},
			delete: async (path, precondition, key) => {
				deleteRequests.push({ path, precondition, key });
				throw new SyncTransportError(412, "precondition_failed");
			},
			rename: async () => {
				throw new Error("Unexpected rename");
			},
		};
		const deleteRequests: Array<{
			path: string;
			precondition: DevicePrecondition;
			key: string;
		}> = [];
		const engine = createApplyEngine(journal, vault, remote);
		const reconciliation = new ReconciliationController(
			journal,
			engine,
			vault,
			remote,
		);
		let stateAtRejection: ReturnType<DeviceJournal["snapshot"]> | undefined;
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: engine,
			now: () => 1_800_000_000_000,
			recoverPrecondition: async (operation) => {
				await reconciliation.recoverPrecondition(operation);
				stateAtRejection = journal.snapshot();
				expect(await vault.read("note.md")).toBe(remoteText);
				expect(stateAtRejection.base["note.md"]).toEqual({
					deleted: false,
					rev: 2,
					hash: remoteHash,
				});
			},
		});

		vault.files.delete("note.md");
		await controller.observe({ type: "delete", path: "note.md" });
		const operation = journal.snapshot().pending_ops[0];
		expect(operation?.op).toBe("delete");
		await controller.flush();

		expect(deleteRequests).toHaveLength(1);
		expect(deleteRequests[0]?.precondition).toEqual({
			kind: "match",
			epoch,
			rev: 1,
		});
		expect(await vault.read("note.md")).toBe(remoteText);
		expect(journal.snapshot().cursor).toBe(2);
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 2,
			hash: remoteHash,
		});
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(stateAtRejection?.attention).toEqual([]);
		expect(journal.snapshot().attention).toHaveLength(1);
		expect(journal.snapshot().attention[0]).toMatchObject({
			path: "note.md",
			reason: "Offline delete was cancelled by a newer remote change",
			operation: {
				key: operation?.key,
				op: "delete",
				precondition: { kind: "match", epoch, rev: 1 },
				state: "sent",
			},
		});
		const persisted = await DeviceJournal.open(storage);
		expect(persisted.snapshot().cursor).toBe(2);
		expect(persisted.snapshot().attention).toEqual(
			journal.snapshot().attention,
		);
		controller.close();
		reconciliation.close();
	});

	it("does not create restored binary bytes after close during expected-write persistence", async () => {
		const storage = new MemoryStorage();
		const { controller, journal, remote, vault } =
			await openController(storage);
		const path = "assets/closed-restore.png";
		const bytes = new Uint8Array([0, 255, 7]);
		const hash = await digestBytesForTest(bytes);
		await journal.setBase(path, { deleted: false, rev: 2, hash });
		remote.readAuthority = async () => {
			throw new UnsupportedRemoteTextError(path);
		};
		remote.readBlobAuthority = async (_path, requestEpoch) => ({
			kind: "blob",
			bytes: bytes.slice(),
			epoch: requestEpoch,
			rev: 2,
			hash,
		});
		let resumeWrite!: () => void;
		let startWrite!: () => void;
		const started = new Promise<void>((resolve) => {
			startWrite = resolve;
		});
		const blocked = new Promise<void>((resolve) => {
			resumeWrite = resolve;
		});
		storage.beforeWriteState = async () => {
			storage.beforeWriteState = null;
			startWrite();
			await blocked;
		};

		const scan = controller.scan();
		await started;
		controller.close();
		resumeWrite();
		await expect(scan).rejects.toThrow("Publication controller is closed");

		expect(vault.binaryCreates).toEqual([]);
		expect(vault.binaryFiles.has(path)).toBe(false);
	});

	it("restores a missing blob from its current revision after pruning", async () => {
		const { journal, remote, vault } = await openController();
		const oldBytes = new Uint8Array([1, 2]);
		const currentBytes = new Uint8Array([3, 4]);
		const oldHash = await digestBytesForTest(oldBytes);
		const currentHash = await digestBytesForTest(currentBytes);
		await journal.setBase("assets/restore.png", {
			deleted: false,
			rev: 2,
			hash: oldHash,
		});
		const recoveryRemote: PublicationRemote = {
			readAuthority: async () => {
				throw new UnsupportedRemoteTextError("assets/restore.png");
			},
			readBlobAuthority: async (_path, requestEpoch) => ({
				kind: "blob",
				bytes: currentBytes.slice(),
				epoch: requestEpoch,
				rev: 3,
				hash: currentHash,
			}),
			readCurrentAuthority: async () => {
				throw new Error("Unexpected current text read");
			},
			put: remote.put.bind(remote),
			delete: remote.delete.bind(remote),
			rename: remote.rename.bind(remote),
		};
		const recovery = new PublicationController(journal, vault, recoveryRemote, {
			applyEngine: createApplyEngine(journal, vault, recoveryRemote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
		});

		await recovery.scan();

		expect(vault.binaryFiles.get("assets/restore.png")).toEqual(currentBytes);
		expect(journal.snapshot().expected_writes).toEqual({});
		expect(journal.snapshot().base["assets/restore.png"]).toEqual({
			deleted: false,
			rev: 3,
			hash: currentHash,
		});
	});

	it("does not create startup text after disposal during expected-write persistence", async () => {
		const storage = new MemoryStorage();
		const { controller, journal, vault } = await openController(storage);
		await journal.setBase("note.md", {
			deleted: false,
			rev: 6,
			hash: "b".repeat(64),
		});
		/** Signals that expected-write persistence reached the pause point. */
		let announceWrite: () => void = () => {};
		/** Releases the persisted write after the controller closes. */
		let releaseWrite: () => void = () => {};
		const writeStarted = new Promise<void>((resolve) => {
			announceWrite = resolve;
		});
		const writeGate = new Promise<void>((resolve) => {
			releaseWrite = resolve;
		});
		storage.beforeWriteState = async () => {
			storage.beforeWriteState = null;
			announceWrite();
			await writeGate;
		};
		const scan = controller.scan();
		await writeStarted;
		controller.close();
		releaseWrite();

		await expect(scan).rejects.toThrow("Publication controller is closed");

		expect(vault.creates).toEqual([]);
		expect(await vault.read("note.md")).toBeNull();
		expect(journal.snapshot().expected_writes).toEqual({});
	});

	it("publishes post-rename local edits as puts after the server rename settles", async () => {
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		await journal.setBase("source.md", {
			deleted: false,
			rev: 4,
			hash: await digestText("server source"),
		});
		vault.files.set("target.md", "rewritten links");
		const putCalls: Array<{ text: string; precondition: DevicePrecondition }> =
			[];
		const remote: PublicationRemote = {
			readAuthority: async () => {
				throw new Error("Unexpected pinned read");
			},
			readCurrentAuthority: async (path) =>
				path === "source.md"
					? { deleted: true, text: null, epoch, rev: 5, hash: "" }
					: {
							deleted: false,
							text: "server source",
							epoch,
							rev: 5,
							hash: await digestText("server source"),
						},
			put: async (path, text, precondition) => {
				putCalls.push({ text, precondition });
				const hash = await digestText(text);
				return {
					status: 200,
					path,
					etag: `"${epoch}.6"`,
					seq: 3,
					size: new TextEncoder().encode(text).byteLength,
					hash,
					deleted: false,
				};
			},
			delete: async () => {
				throw new Error("Unexpected delete");
			},
			rename: async (_path, to) => ({
				status: 200,
				path: to,
				etag: `"${epoch}.5"`,
				seq: 2,
				size: new TextEncoder().encode("server source").byteLength,
				hash: await digestText("server source"),
				deleted: false,
			}),
		};
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () => {},
		});
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		await controller.scan();

		expect(journal.snapshot().pending_ops).toHaveLength(1);
		expect(journal.snapshot().pending_ops[0]?.op).toBe("rename");
		await controller.flush();
		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			op: "put",
			path: "target.md",
			state: "queued",
		});
		await controller.flush();

		expect(putCalls).toEqual([
			{
				text: "rewritten links",
				precondition: { kind: "match", epoch, rev: 5 },
			},
		]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("resolves a rename receipt after a newer source recreation and restart", async () => {
		const now = 1_800_000_000_000;
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		const movedText = "renamed source bytes";
		const recreatedText = "new source revision";
		const movedHash = await digestText(movedText);
		const recreatedHash = await digestText(recreatedText);
		await journal.setBase("source.md", {
			deleted: false,
			rev: 1,
			hash: movedHash,
		});
		vault.files.set("target.md", movedText);
		let renameCalls = 0;
		let sourceText = movedText;
		let sourceRev = 1;
		let storedReceipt: PublicationReceipt | null = null;
		const remote: PublicationRemote = {
			readAuthority: async (path, requestEpoch, rev) => {
				expect(path).toBe("source.md");
				expect(requestEpoch).toBe(epoch);
				expect(rev).toBe(3);
				return {
					deleted: false,
					text: recreatedText,
					epoch,
					rev,
					hash: recreatedHash,
				};
			},
			readCurrentAuthority: async () => ({
				deleted: false,
				text: sourceText,
				epoch,
				rev: sourceRev,
				hash: await digestText(sourceText),
			}),
			put: async () => {
				throw new Error("Unexpected put");
			},
			delete: async () => {
				throw new Error("Unexpected delete");
			},
			rename: async (_path, to) => {
				renameCalls += 1;
				if (storedReceipt) return storedReceipt;
				storedReceipt = {
					status: 201,
					path: to,
					etag: `"${epoch}.2"`,
					seq: 2,
					size: new TextEncoder().encode(movedText).byteLength,
					hash: movedHash,
					deleted: false,
				};
				sourceText = recreatedText;
				sourceRev = 3;
				throw new Error("Committed rename response was lost");
			},
		};
		const first = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => now,
			recoverPrecondition: async () => {},
		});
		await first.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		await first.flush();
		expect(journal.snapshot().pending_ops[0]).toMatchObject({ state: "sent" });
		first.close();
		const restartedJournal = await DeviceJournal.open(storage);
		const restartedEngine = createApplyEngine(restartedJournal, vault, remote);
		const restarted = new PublicationController(
			restartedJournal,
			vault,
			remote,
			{
				applyEngine: restartedEngine,
				now: () => now + 2_000,
				recoverPrecondition: async () => {},
			},
		);

		await restarted.flush();

		expect(await vault.read("source.md")).toBe(recreatedText);
		expect(renameCalls).toBe(2);
		expect(restartedJournal.snapshot().pending_ops).toEqual([]);
		expect(restartedJournal.snapshot().base["source.md"]).toEqual({
			deleted: false,
			rev: 3,
			hash: recreatedHash,
		});
		expect(restartedJournal.snapshot().base["target.md"]).toEqual({
			deleted: false,
			rev: 2,
			hash: movedHash,
		});
		expect(restartedJournal.snapshot().cursor).toBeNull();
		const reconciliation = new ReconciliationController(
			restartedJournal,
			restartedEngine,
			vault,
			{
				manifest: async () => {
					throw new Error("Unexpected manifest read");
				},
				createText: async () => {
					throw new Error("Unexpected enrollment create");
				},
				changes: async (requestEpoch, since) => {
					expect(requestEpoch).toBe(epoch);
					expect(since).toBe(1);
					return {
						epoch,
						head_seq: 3,
						entries: [
							{
								seq: 2,
								op: "rename",
								from_path: "source.md",
								from_etag: `"${epoch}.2"`,
								path: "target.md",
								etag: `"${epoch}.2"`,
								hash: movedHash,
								origin: "device",
								at: 0,
							},
							{
								seq: 3,
								op: "put",
								path: "source.md",
								etag: `"${epoch}.3"`,
								hash: recreatedHash,
								origin: "other_device",
								at: 0,
							},
						],
					};
				},
			},
		);
		await restartedJournal.setCursor(epoch, 1);
		await reconciliation.replay();
		expect(await vault.read("source.md")).toBe(recreatedText);
		expect(await vault.read("target.md")).toBe(movedText);
		expect(restartedJournal.snapshot().pending_apply).toEqual([]);
		expect(restartedJournal.snapshot().cursor).toBe(3);
		restarted.close();
		reconciliation.close();
	});

	it.each(["none", "restart", "edited_copy"])(
		"preserves source authority after a lost rename receipt with recovery=%s",
		async (recovery) => {
			const storage = new MemoryStorage();
			const vault = new MemoryVault();
			let journal = await DeviceJournal.open(storage);
			await journal.resetEpoch(epoch);
			const moved = "original source bytes";
			const local = "new local source bytes";
			const remoteText = "other device source bytes";
			const movedHash = await digestText(moved);
			const remoteHash = await digestText(remoteText);
			await journal.setBase("source.md", {
				deleted: false,
				rev: 1,
				hash: movedHash,
			});
			vault.files.set("target.md", moved);
			let now = 1_800_000_000_000;
			let storedReceipt: PublicationReceipt | null = null;
			const renameKeys: string[] = [];
			const puts: Array<{
				path: string;
				text: string;
				precondition: DevicePrecondition;
			}> = [];
			let currentSource = moved;
			let currentRev = 1;
			const remote: PublicationRemote = {
				readAuthority: async (path, requestEpoch, rev) => {
					expect(path).toBe("source.md");
					expect(requestEpoch).toBe(epoch);
					expect(rev).toBe(3);
					return {
						deleted: false,
						text: remoteText,
						epoch,
						rev,
						hash: remoteHash,
					};
				},
				readCurrentAuthority: async () => ({
					deleted: false,
					text: currentSource,
					epoch,
					rev: currentRev,
					hash: await digestText(currentSource),
				}),
				put: async (path, text, precondition) => {
					puts.push({ path, text, precondition });
					if (path === "source.md") currentSource = text;
					return {
						status: 201,
						path,
						etag: `"${epoch}.4"`,
						seq: 4,
						size: new TextEncoder().encode(text).byteLength,
						hash: await digestText(text),
						deleted: false,
					};
				},
				delete: async () => {
					throw new Error("Unexpected delete");
				},
				rename: async (_path, to, _precondition, key) => {
					renameKeys.push(key);
					if (storedReceipt) return storedReceipt;
					storedReceipt = {
						status: 201,
						path: to,
						etag: `"${epoch}.2"`,
						seq: 2,
						size: new TextEncoder().encode(moved).byteLength,
						hash: movedHash,
						deleted: false,
					};
					throw new Error("Committed rename response was lost");
				},
			};
			let controller = new PublicationController(journal, vault, remote, {
				applyEngine: createApplyEngine(journal, vault, remote),
				now: () => now,
				recoverPrecondition: async () => {},
			});
			await controller.observe({
				type: "rename",
				path: "source.md",
				to: "target.md",
			});
			await controller.flush();
			const rename = journal.snapshot().pending_ops[0];
			vault.files.set("source.md", local);
			await controller.observe({ type: "create", path: "source.md" });
			const sourcePut = journal.snapshot().pending_ops[1];
			expect(sourcePut).toMatchObject({
				state: "queued",
				precondition: { kind: "match", epoch, rev: 1 },
			});
			currentSource = remoteText;
			currentRev = 3;
			now += 2_000;
			if (recovery !== "none") {
				const create = vault.create.bind(vault);
				/** Stops after the durable conflict name reaches a visible file. */
				vault.create = async (path, text) => {
					const result = await create(path, text);
					vault.create = create;
					throw new Error(`Interrupted after conflict create: ${result}`);
				};
			}
			await controller.flush();
			if (recovery !== "none") {
				expect(journal.snapshot().pending_ops[0]?.key).toBe(rename?.key);
				expect(journal.snapshot().base["source.md"]?.rev).toBe(1);
				expect(journal.snapshot().pending_ops[1]).toEqual(sourcePut);
				if (recovery === "edited_copy") {
					const copyPath = [...vault.files.keys()].find((path) =>
						path.includes("conflict Test Device"),
					);
					expect(copyPath).toBeDefined();
					if (!copyPath) throw new Error("Expected visible conflict copy");
					vault.files.set(copyPath, "edited conflict copy");
				}
				controller.close();
				journal = await DeviceJournal.open(storage);
				controller = new PublicationController(journal, vault, remote, {
					applyEngine: createApplyEngine(journal, vault, remote),
					now: () => now,
					recoverPrecondition: async () => {},
				});
				now += 4_000;
				await controller.flush();
				if (recovery === "edited_copy") {
					expect(currentSource).toBe(remoteText);
					expect(await vault.read("source.md")).toBe(local);
					expect(journal.snapshot().base["source.md"]?.rev).toBe(1);
					expect(journal.snapshot().pending_ops[0]?.key).toBe(rename?.key);
					expect(journal.snapshot().pending_ops[1]).toEqual(sourcePut);
					expect(journal.snapshot().pending_apply).toHaveLength(1);
					expect(journal.snapshot().attention).toEqual(
						expect.arrayContaining([
							expect.objectContaining({
								reason: "Conflict copy was edited before the apply finished",
							}),
						]),
					);
					expect(puts).toEqual([]);
					controller.close();
					return;
				}
			}
			expect(currentSource).toBe(remoteText);
			expect(await vault.read("source.md")).toBe(remoteText);
			expect(await vault.read("target.md")).toBe(moved);
			const copies = [...vault.files].filter(
				([path, text]) => path !== "source.md" && text === local,
			);
			expect(copies).toHaveLength(1);
			expect(copies[0]?.[0]).toContain("conflict Test Device");
			expect(puts).toEqual([]);
			expect(journal.snapshot().pending_ops).toEqual([]);
			expect(journal.snapshot().base["source.md"]).toEqual({
				deleted: false,
				rev: 3,
				hash: remoteHash,
			});
			expect(journal.snapshot().cursor).toBeNull();
			expect(new Set(renameKeys)).toEqual(new Set([rename?.key]));
			controller.close();
			journal = await DeviceJournal.open(storage);
			controller = new PublicationController(journal, vault, remote, {
				applyEngine: createApplyEngine(journal, vault, remote),
				now: () => now,
				recoverPrecondition: async () => {},
			});
			await controller.flush();
			expect(puts).toEqual([]);
			expect([...vault.files].filter(([, text]) => text === local)).toEqual(
				copies,
			);
			await controller.scan();
			await controller.flush();
			expect(puts).toEqual([
				{ path: copies[0]?.[0], text: local, precondition: { kind: "absent" } },
			]);
			expect(currentSource).toBe(remoteText);
			controller.close();
		},
	);

	it("keeps source successor authority from newer confirmed apply, not an older rename observation", async () => {
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const remote = new MemoryRemote();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		const moved = "original rename bytes";
		const observed = "source revision three";
		const confirmed = "source revision four";
		const local = "edit after confirmed source revision four";
		const movedHash = await digestText(moved);
		await journal.setBase("source.md", {
			deleted: false,
			rev: 1,
			hash: movedHash,
		});
		vault.files.set("target.md", moved);
		let now = 1_800_000_000_000;
		let receiptLost = false;
		remote.rename = async () => {
			if (!receiptLost) {
				receiptLost = true;
				throw new Error("Committed rename response was lost");
			}
			return {
				status: 201,
				path: "target.md",
				etag: `"${epoch}.2"`,
				seq: 2,
				size: new TextEncoder().encode(moved).byteLength,
				hash: movedHash,
				deleted: false,
			};
		};
		remote.readAuthority = async (path, requestEpoch, rev) => {
			expect(path).toBe("source.md");
			expect(requestEpoch).toBe(epoch);
			expect(rev).toBe(4);
			return {
				deleted: false,
				text: confirmed,
				epoch,
				rev,
				hash: await digestText(confirmed),
			};
		};
		remote.readCurrentAuthority = async () => ({
			deleted: false,
			text: observed,
			epoch,
			rev: 3,
			hash: await digestText(observed),
		});
		const engine = createApplyEngine(journal, vault, remote);
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: engine,
			now: () => now,
			recoverPrecondition: async () => {},
		});
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		await controller.flush();
		await engine.apply({
			seq: 4,
			op: "put",
			path: "source.md",
			etag: `"${epoch}.4"`,
			hash: await digestText(confirmed),
			origin: "other_device",
			at: 0,
		});
		expect(await vault.read("source.md")).toBe(confirmed);
		vault.files.set("source.md", local);
		await controller.observe({ type: "modify", path: "source.md" });
		const sourcePut = journal.snapshot().pending_ops[1];
		remote.put = async (path, text, precondition, key) => {
			remote.writes.push({ path, text, precondition, key });
			throw new Error("Source put response was lost");
		};
		now += 2_000;
		await controller.flush();
		expect(remote.writes).toEqual([
			{
				path: "source.md",
				text: local,
				key: sourcePut?.key,
				precondition: { kind: "match", epoch, rev: 4 },
			},
		]);
		expect(journal.snapshot().base["source.md"]).toEqual({
			deleted: false,
			rev: 4,
			hash: await digestText(confirmed),
		});
		expect(await vault.read("source.md")).toBe(local);
		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			state: "sent",
			key: sourcePut?.key,
		});
		controller.close();
		const restartedJournal = await DeviceJournal.open(storage);
		const restarted = new PublicationController(
			restartedJournal,
			vault,
			remote,
			{
				applyEngine: createApplyEngine(restartedJournal, vault, remote),
				now: () => now,
				recoverPrecondition: async () => {},
			},
		);
		now += 2_000;
		await restarted.flush();
		expect(remote.writes).toHaveLength(2);
		expect(remote.writes[1]).toEqual(remote.writes[0]);
		expect(restartedJournal.snapshot().cursor).toBeNull();
		restarted.close();
	});

	it("admits a live case-only rename with distinct canonical spellings", async () => {
		const { controller, journal } = await openController();
		await journal.setBase("notes/a.md", {
			deleted: false,
			rev: 4,
			hash: await digestText("case rename"),
		});

		await controller.observe({
			type: "rename",
			path: "notes/a.md",
			to: "notes/A.md",
		});

		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			op: "rename",
			path: "notes/a.md",
			to: "notes/A.md",
			precondition: { kind: "match", epoch, rev: 4 },
		});
		controller.close();
	});

	it("does not publish a live edit event when the text still matches its base", async () => {
		const { controller, journal, vault } = await openController();
		const text = "unchanged confirmed text";
		await journal.setBase("note.md", {
			deleted: false,
			rev: 3,
			hash: await digestText(text),
		});
		vault.files.set("note.md", text);

		await controller.observe({ type: "modify", path: "note.md" });

		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("consumes only the exact expected-write echo and queues a concurrent edit", async () => {
		const { controller, journal, vault } = await openController();
		const originalHash = await digestText("remote apply");
		await journal.setExpectedWrite("note.md", originalHash);
		vault.files.set("note.md", "remote apply");
		await controller.observe({ type: "modify", path: "note.md" });
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().expected_writes["note.md"]).toBeUndefined();

		await journal.setExpectedWrite("note.md", originalHash);
		vault.files.set("note.md", "user edit during apply");
		await controller.observe({ type: "modify", path: "note.md" });
		expect(journal.snapshot().pending_ops).toHaveLength(1);
		expect(
			await journal.readPayload(
				journal.snapshot().pending_ops[0]?.payload_ref ?? "",
				journal.snapshot().pending_ops[0]?.payload_hash ?? "",
			),
		).toEqual(new TextEncoder().encode("user edit during apply"));
		controller.close();
	});

	it("consumes exact blob apply echoes and queues different concurrent bytes", async () => {
		const { controller, journal, vault } = await openController();
		const path = "assets/echo.png";
		const appliedBytes = new Uint8Array([0, 255, 1]);
		const appliedHash = await digestBytesForTest(appliedBytes);
		await journal.setExpectedWrite(path, appliedHash);
		vault.binaryFiles.set(path, appliedBytes.slice());

		await controller.observe({ type: "modify", path });

		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().expected_writes[path]).toBeUndefined();

		const concurrentBytes = new Uint8Array([2, 254, 3]);
		await journal.setExpectedWrite(path, appliedHash);
		vault.binaryFiles.set(path, concurrentBytes.slice());

		await controller.observe({ type: "modify", path });

		const pending = journal.snapshot().pending_ops;
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			op: "put",
			path,
			precondition: { kind: "absent" },
		});
		expect(
			await journal.readPayload(
				pending[0]?.payload_ref ?? "",
				pending[0]?.payload_hash ?? "",
			),
		).toEqual(concurrentBytes);
		expect(journal.snapshot().expected_writes[path]).toBe(appliedHash);
		controller.close();
	});

	it("stops after revocation and keeps every unsent operation and payload", async () => {
		const { controller, journal, remote, vault, storage } =
			await openController();
		vault.files.set("one.md", "first queued text");
		vault.files.set("two.md", "second queued text");
		await controller.scan();
		remote.failure = new SyncTransportError(401, "revoked");

		await controller.flush();

		expect(remote.writes).toHaveLength(1);
		expect(journal.snapshot().pending_ops).toHaveLength(2);
		for (const operation of journal.snapshot().pending_ops)
			expect(await storage.readPayload(operation.payload_ref)).toEqual(
				new TextEncoder().encode(
					operation.path === "one.md"
						? "first queued text"
						: "second queued text",
				),
			);
		expect(journal.snapshot().attention).toContainEqual({
			path: "one.md",
			reason: "Device authorization was revoked",
		});
		controller.close();
	});

	it("does not report a generic 401 as device revocation", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("private.md", "local text");
		await controller.scan();
		remote.failure = new SyncTransportError(401, "unauthorized");

		await controller.flush();

		expect(
			journal
				.snapshot()
				.attention.some(
					(item: { reason: string }) =>
						item.reason === "Device authorization was revoked",
				),
		).toBe(false);
		expect(journal.snapshot().attention).toContainEqual(
			expect.objectContaining({ path: "private.md", reason: "unauthorized" }),
		);
		controller.close();
	});

	it("retains rejected payload evidence after a text size refusal", async () => {
		const { controller, journal, remote, storage, vault } =
			await openController();
		vault.files.set("note.md", "oversize refusal evidence");
		await controller.scan();
		remote.failure = new SyncTransportError(413, "text_too_large");
		await controller.flush();
		const retained = journal.snapshot().attention[0]?.operation;
		expect(retained).toMatchObject({ state: "sent", path: "note.md" });
		expect(await storage.readPayload(retained?.payload_ref ?? "")).toEqual(
			new TextEncoder().encode("oversize refusal evidence"),
		);
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("cancels an unsent create when a live delete arrives before flush", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("new.md", "not yet published");
		await controller.observe({ type: "create", path: "new.md" });
		vault.files.delete("new.md");

		await controller.observe({ type: "delete", path: "new.md" });
		await controller.flush();

		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(remote.writes).toEqual([]);
		expect(remote.deletes).toEqual([]);
		controller.close();
	});

	it("preserves a sent create and queues its delete after the receipt", async () => {
		let now = 1_800_000_000_000;
		const { controller, journal, remote, vault } = await openController(
			undefined,
			undefined,
			undefined,
			() => now,
		);
		vault.files.set("new.md", "uncertain create");
		await controller.observe({ type: "create", path: "new.md" });
		remote.failure = new Error("Create response was lost");
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		if (!sent) throw new Error("Expected a sent create");
		vault.files.delete("new.md");
		await controller.observe({ type: "delete", path: "new.md" });

		expect(journal.snapshot().pending_ops).toMatchObject([
			{ key: sent.key, state: "sent", op: "put" },
			{ state: "queued", op: "delete", depends_on: sent.key },
		]);
		now += 2_000;
		await controller.flush();

		expect(remote.writes).toHaveLength(2);
		expect(remote.writes[0]?.key).toBe(sent.key);
		expect(remote.writes[1]?.precondition).toEqual({ kind: "absent" });
		expect(remote.deletes[0]?.precondition).toEqual({
			kind: "match",
			epoch,
			rev: 1,
		});
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().base["new.md"]).toEqual({
			deleted: true,
			rev: 2,
		});
		controller.close();
	});

	it("does not delete a newer edit after a delayed create receipt", async () => {
		let now = 1_800_000_000_000;
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		const createdText = "created locally";
		const remoteEdit = "another device edit";
		let serverRev = 0;
		let serverText = "";
		let storedReceipt: PublicationReceipt | null = null;
		const writes: Array<{ key: string; precondition: DevicePrecondition }> = [];
		const deletes: Array<{ key: string; precondition: DevicePrecondition }> =
			[];
		const remote: PublicationRemote = {
			readAuthority: async () => {
				throw new Error("Unexpected pinned read");
			},
			readCurrentAuthority: async () => ({
				deleted: false,
				text: serverText,
				epoch,
				rev: serverRev,
				hash: await digestText(serverText),
			}),
			put: async (path, text, precondition, key) => {
				writes.push({ key, precondition });
				if (!storedReceipt) {
					serverRev = 1;
					serverText = text;
					storedReceipt = {
						status: 201,
						path,
						etag: `"${epoch}.1"`,
						seq: 1,
						size: new TextEncoder().encode(text).byteLength,
						hash: await digestText(text),
						deleted: false,
					};
					throw new Error("Committed create response was lost");
				}
				return storedReceipt;
			},
			delete: async (path, precondition, key) => {
				deletes.push({ key, precondition });
				if (precondition.kind !== "match" || precondition.rev !== serverRev)
					throw new SyncTransportError(412, "precondition_failed");
				serverRev += 1;
				serverText = "";
				return {
					status: 200,
					path,
					etag: `"${epoch}.${serverRev}"`,
					seq: serverRev,
					size: 0,
					hash: "",
					deleted: true,
				};
			},
			rename: async () => {
				throw new Error("Unexpected rename");
			},
		};
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => now,
			recoverPrecondition: async () => {},
		});
		vault.files.set("note.md", createdText);
		await controller.observe({ type: "create", path: "note.md" });
		await controller.flush();
		const created = journal.snapshot().pending_ops[0];
		if (!created) throw new Error("Expected a sent create");
		vault.files.delete("note.md");
		await controller.observe({ type: "delete", path: "note.md" });
		const engine = new TextApplyEngine(
			journal,
			vault,
			{ read: async () => remoteEdit },
			{ deviceName: "Test Device" },
		);
		await engine.apply({
			seq: 2,
			op: "put",
			path: "note.md",
			etag: `"${epoch}.2"`,
			hash: await digestText(remoteEdit),
			origin: "remote",
			at: 2,
		});
		serverRev = 2;
		serverText = remoteEdit;
		now += 2_000;

		await controller.flush();

		expect(writes).toHaveLength(2);
		expect(writes[1]).toEqual({
			key: created.key,
			precondition: { kind: "absent" },
		});
		expect(deletes).toEqual([]);
		expect(serverText).toBe(remoteEdit);
		expect(await vault.read("note.md")).toBe(remoteEdit);
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 2,
			hash: await digestText(remoteEdit),
		});
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(
			journal
				.snapshot()
				.attention.some(
					(item: { operation?: PendingOperation }) =>
						item.operation?.op === "delete",
				),
		).toBe(true);
		controller.close();
		engine.close();
	});

	it("blocks a dependent delete when its sent create is rejected", async () => {
		let now = 1_800_000_000_000;
		const { controller, journal, remote, vault } = await openController(
			undefined,
			undefined,
			undefined,
			() => now,
		);
		vault.files.set("new.md", "uncertain create");
		await controller.observe({ type: "create", path: "new.md" });
		remote.failure = new Error("Create response was lost");
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		if (!sent) throw new Error("Expected a sent create");
		vault.files.delete("new.md");
		await controller.observe({ type: "delete", path: "new.md" });
		now += 2_000;
		remote.failure = new SyncTransportError(412, "precondition_failed");

		await controller.flush();

		expect(remote.deletes).toEqual([]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().attention).toMatchObject([
			{ operation: { key: sent.key, state: "sent", op: "put" } },
			{
				path: "new.md",
				reason: "Delete intent was blocked by its rejected create",
				operation: {
					state: "queued",
					op: "delete",
					depends_on: sent.key,
				},
			},
		]);
		controller.close();
	});

	it("rejects a delayed delete when remote apply restores a newer revision", async () => {
		/** Signals that an unrelated mutation blocks the publication queue. */
		let announceRequest: () => void = () => {};
		/** Releases that mutation after reconciliation restores the target. */
		let releaseResponse: () => void = () => {};
		const requestStarted = new Promise<void>((resolve) => {
			announceRequest = resolve;
		});
		const responseGate = new Promise<void>((resolve) => {
			releaseResponse = resolve;
		});
		const remote = new MemoryRemote();
		remote.beforeReceipt = async () => {
			announceRequest();
			await responseGate;
		};
		const { controller, journal, vault } = await openController(
			undefined,
			undefined,
			remote,
		);
		const oldText = "revision one";
		await journal.setBase("target.md", {
			deleted: false,
			rev: 1,
			hash: await digestText(oldText),
		});
		vault.files.set("target.md", oldText);
		vault.files.set("blocker.md", "unrelated publication");
		await controller.observe({ type: "create", path: "blocker.md" });
		const flush = controller.flush();
		await requestStarted;
		vault.files.delete("target.md");
		const deletion = controller.observe({ type: "delete", path: "target.md" });
		const newerText = "restored remote revision two";
		const engine = new TextApplyEngine(
			journal,
			vault,
			{ read: async () => newerText },
			{ deviceName: "Test Device" },
		);
		await engine.apply({
			seq: 2,
			op: "put",
			path: "target.md",
			etag: `"${epoch}.2"`,
			hash: await digestText(newerText),
			origin: "remote",
			at: 2,
		});
		releaseResponse();
		await flush;
		await deletion;

		await controller.flush();

		expect(remote.deletes).toEqual([]);
		expect(await vault.read("target.md")).toBe(newerText);
		expect(journal.snapshot().base["target.md"]).toMatchObject({
			rev: 2,
			hash: await digestText(newerText),
		});
		controller.close();
		engine.close();
	});

	it("does not admit a rename against a source restored after its event", async () => {
		/** Signals that an unrelated mutation blocks the publication queue. */
		let announceRequest: () => void = () => {};
		/** Releases that mutation after reconciliation restores the source. */
		let releaseResponse: () => void = () => {};
		const requestStarted = new Promise<void>((resolve) => {
			announceRequest = resolve;
		});
		const responseGate = new Promise<void>((resolve) => {
			releaseResponse = resolve;
		});
		const remote = new MemoryRemote();
		remote.beforeReceipt = async () => {
			announceRequest();
			await responseGate;
		};
		const { controller, journal, vault } = await openController(
			undefined,
			undefined,
			remote,
		);
		const oldText = "source revision one";
		await journal.setBase("source.md", {
			deleted: false,
			rev: 1,
			hash: await digestText(oldText),
		});
		vault.files.set("target.md", oldText);
		vault.files.set("blocker.md", "unrelated publication");
		await controller.observe({ type: "create", path: "blocker.md" });
		const flush = controller.flush();
		await requestStarted;
		const rename = controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		const newerText = "source revision two";
		const engine = new TextApplyEngine(
			journal,
			vault,
			{ read: async () => newerText },
			{ deviceName: "Test Device" },
		);
		await engine.apply({
			seq: 2,
			op: "put",
			path: "source.md",
			etag: `"${epoch}.2"`,
			hash: await digestText(newerText),
			origin: "remote",
			at: 2,
		});
		releaseResponse();
		await flush;
		await rename;

		expect(remote.renames).toEqual([]);
		expect(await vault.read("source.md")).toBe(newerText);
		expect(await vault.read("target.md")).toBe(oldText);
		expect(
			journal
				.snapshot()
				.pending_ops.some(
					(operation: PendingOperation) => operation.op === "rename",
				),
		).toBe(false);
		expect(journal.snapshot().pending_ops).toMatchObject([
			{ op: "put", path: "target.md", precondition: { kind: "absent" } },
		]);
		controller.close();
		engine.close();
	});

	it("does not trash a stale rename destination after disposal during its read", async () => {
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		const oldText = "moved source bytes";
		await journal.setBase("source.md", {
			deleted: false,
			rev: 1,
			hash: await digestText(oldText),
		});
		vault.files.set("target.md", oldText);
		vault.binaryReadTextDisabled.add("target.md");
		const remote: PublicationRemote = {
			readAuthority: async () => {
				throw new Error("Unexpected pinned read");
			},
			readCurrentAuthority: async () => ({
				deleted: false,
				text: "new source bytes",
				epoch,
				rev: 2,
				hash: await digestText("new source bytes"),
			}),
			put: async () => {
				throw new Error("Unexpected put");
			},
			delete: async () => {
				throw new Error("Unexpected delete");
			},
			rename: async () => {
				throw new SyncTransportError(412, "precondition_failed");
			},
		};
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine: createApplyEngine(journal, vault, remote),
			now: () => 1_800_000_000_000,
			recoverPrecondition: async () =>
				journal.setBase("source.md", {
					deleted: false,
					rev: 2,
					hash: await digestText("new source bytes"),
				}),
		});
		await controller.observe({
			type: "rename",
			path: "source.md",
			to: "target.md",
		});
		/** Signals that stale rename cleanup reached its destination read. */
		let announceRead: () => void = () => {};
		/** Releases the read after publication closes. */
		let releaseRead: () => void = () => {};
		const readStarted = new Promise<void>((resolve) => {
			announceRead = resolve;
		});
		const readGate = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		vault.beforeRead = async (path) => {
			if (path !== "target.md") return;
			announceRead();
			await readGate;
		};
		const flushing = controller.flush();
		await readStarted;
		controller.close();
		releaseRead();

		await expect(flushing).rejects.toThrow("Publication controller is closed");

		expect(vault.trashes).toEqual([]);
		expect(await vault.read("target.md")).toBe(oldText);
	});

	it("does not restore a file while an explicit live delete is pending", async () => {
		const { controller, journal, vault } = await openController();
		await journal.setBase("note.md", {
			deleted: false,
			rev: 3,
			hash: await digestText("server text"),
		});
		await controller.observe({ type: "delete", path: "note.md" });

		await controller.scan();

		expect(await vault.read("note.md")).toBeNull();
		expect(journal.snapshot().pending_ops[0]).toMatchObject({ op: "delete" });
		controller.close();
	});

	it("publishes only an explicit delete under its exact observed source revision", async () => {
		const { controller, journal, remote } = await openController();
		await journal.setBase("note.md", {
			deleted: false,
			rev: 3,
			hash: await digestText("confirmed text"),
		});
		await controller.observe({ type: "delete", path: "note.md" });

		await controller.flush();

		expect(remote.deletes).toHaveLength(1);
		expect(remote.deletes[0]).toMatchObject({
			path: "note.md",
			precondition: { kind: "match", epoch, rev: 3 },
		});
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: true,
			rev: 4,
		});
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("does not advance the feed cursor from a successful mutation receipt", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("note.md", "local edit");
		await controller.scan();
		await controller.flush();

		expect(remote.writes).toHaveLength(1);
		expect(journal.snapshot().cursor).toBeNull();
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 1,
			hash: await digestText("local edit"),
		});
		controller.close();
	});

	it("does not send scan bytes after a newer remote apply changes the base and file", async () => {
		const { controller, journal, remote, vault } = await openController();
		const oldBase = "old confirmed text";
		await journal.setBase("note.md", {
			deleted: false,
			rev: 1,
			hash: await digestText(oldBase),
		});
		vault.files.set("note.md", "queued local bytes");
		await controller.scan();
		const newerText = "new authoritative text";
		const engine = new TextApplyEngine(
			journal,
			vault,
			{ read: async () => newerText },
			{ deviceName: "Test Device" },
		);
		await engine.apply({
			seq: 5,
			op: "put",
			path: "note.md",
			etag: `"${epoch}.5"`,
			hash: await digestText(newerText),
			origin: "remote",
			at: 5,
		});

		await controller.flush();

		expect(await vault.read("note.md")).toBe(newerText);
		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 5,
			hash: await digestText(newerText),
		});
		expect(remote.writes).toEqual([]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(
			[...vault.files.entries()].some(
				([path, text]) =>
					path.includes("(conflict ") && text === "queued local bytes",
			),
		).toBe(true);
		controller.close();
		engine.close();
	});

	it.each([
		{ edited: false, bytes: [71, 72], label: "unchanged" },
		{ edited: true, bytes: [73, 74], label: "edited" },
	] as const)(
		"recovers a rejected binary rename with an $label moved destination",
		async ({ edited, bytes: byteValues }) => {
			const storage = new MemoryStorage();
			const vault = new MemoryVault();
			const journal = await DeviceJournal.open(storage);
			await journal.resetEpoch(epoch);
			const sourcePath = "assets/source.png";
			const destinationPath = "assets/destination.png";
			const original = new Uint8Array([71, 72]);
			const destination = new Uint8Array(byteValues);
			const sourceHash = await digestBytesForTest(original);
			const currentHash = await digestBytesForTest(new Uint8Array([75, 76]));
			await journal.setBase(sourcePath, {
				deleted: false,
				rev: 1,
				hash: sourceHash,
			});
			vault.binaryFiles.set(destinationPath, destination.slice());
			const remote = new MemoryRemote();
			remote.rename = async () => {
				throw new SyncTransportError(412, "precondition_failed");
			};
			const applyEngine = createApplyEngine(journal, vault, remote);
			const controller = new PublicationController(journal, vault, remote, {
				applyEngine,
				now: () => 1_800_000_000_000,
				recoverPrecondition: async () =>
					journal.setBase(sourcePath, {
						deleted: false,
						rev: 2,
						hash: currentHash,
					}),
			});
			await controller.observe({
				type: "rename",
				path: sourcePath,
				to: destinationPath,
			});

			await controller.flush();

			if (edited) {
				expect(vault.binaryFiles.get(destinationPath)).toEqual(destination);
				expect(journal.snapshot().pending_ops).toContainEqual(
					expect.objectContaining({
						op: "put",
						path: destinationPath,
						state: "queued",
					}),
				);
				await controller.flush();
				expect(remote.blobWrites).toContainEqual(
					expect.objectContaining({
						path: destinationPath,
						bytes: destination,
					}),
				);
			} else {
				expect(vault.binaryFiles.has(destinationPath)).toBe(false);
				expect(vault.binaryTrashes).toEqual([destinationPath]);
				expect(journal.snapshot().pending_ops).toEqual([]);
			}
			controller.close();
			applyEngine.close();
		},
	);

	it.each([
		{ cursor: 1, destination: "original source bytes", label: "clean before" },
		{ cursor: 2, destination: "original source bytes", label: "clean after" },
		{
			cursor: 1,
			destination: "edited destination bytes",
			label: "edited before",
		},
		{
			cursor: 2,
			destination: "edited destination bytes",
			label: "edited after",
		},
	] as const)(
		"recovers a $label stale rename when the feed cursor is $cursor",
		async ({ cursor, destination }) => {
			const storage = new MemoryStorage();
			const vault = new MemoryVault();
			const journal = await DeviceJournal.open(storage);
			await journal.resetEpoch(epoch);
			const oldSource = "original source bytes";
			const currentSource = "new remote source bytes";
			const oldHash = await digestText(oldSource);
			const currentHash = await digestText(currentSource);
			await journal.setBase("x.md", {
				deleted: false,
				rev: 1,
				hash: oldHash,
			});
			await journal.setCursor(epoch, cursor);
			vault.files.set("y.md", destination);
			if (destination === oldSource) vault.binaryReadTextDisabled.add("y.md");
			let feedReads = 0;
			const published: Array<{
				path: string;
				text: string;
				precondition: DevicePrecondition;
			}> = [];
			const remote: PublicationRemote &
				ReconciliationRemote & {
					/** Reads exact text for the matching current source revision only. */
					read(
						path: string,
						epoch: string,
						rev: number,
					): Promise<string | null>;
				} = {
				readAuthority: async (_path, requestEpoch, rev) => ({
					deleted: false,
					text: currentSource,
					epoch: requestEpoch,
					rev,
					hash: currentHash,
				}),
				readCurrentAuthority: async () => ({
					deleted: false,
					text: currentSource,
					epoch,
					rev: 2,
					hash: currentHash,
				}),
				read: async (_path, _requestEpoch, rev) =>
					rev === 2 ? currentSource : null,
				manifest: async () => {
					throw new Error("Unexpected manifest read");
				},
				changes: async (_requestEpoch, since) => {
					feedReads += 1;
					return {
						epoch,
						head_seq: 2,
						entries:
							since < 2
								? [
										{
											seq: 2,
											op: "put" as const,
											path: "x.md",
											etag: `"${epoch}.2"`,
											hash: currentHash,
											origin: "remote",
											at: 2,
										},
									]
								: [],
					};
				},
				createText: async () => {
					throw new Error("Unexpected enrollment create");
				},
				put: async (path, text, precondition, _key) => {
					published.push({ path, text, precondition });
					return {
						status: 201,
						path,
						etag: `"${epoch}.3"`,
						seq: 3,
						size: new TextEncoder().encode(text).byteLength,
						hash: await digestText(text),
						deleted: false,
					};
				},
				delete: async () => {
					throw new Error("Unexpected delete");
				},
				rename: async () => {
					throw new SyncTransportError(412, "precondition_failed");
				},
			};
			const engine = new TextApplyEngine(journal, vault, remote, {
				deviceName: "Test Device",
			});
			const reconciliation = new ReconciliationController(
				journal,
				engine,
				vault,
				remote,
			);
			let activeReconciliation = reconciliation;
			let activeJournal = journal;
			let activeController = new PublicationController(journal, vault, remote, {
				applyEngine: engine,
				now: () => 1_800_000_000_000,
				recoverPrecondition: (operation) =>
					activeReconciliation.recoverPrecondition(operation),
			});
			await activeController.observe({
				type: "rename",
				path: "x.md",
				to: "y.md",
			});

			if (cursor === 2 && destination === oldSource) {
				vault.afterTrash = () => {
					vault.afterTrash = null;
					throw new Error("simulated interruption after trash");
				};
				await expect(activeController.flush()).rejects.toThrow(
					"simulated interruption after trash",
				);
				expect(journal.snapshot().pending_ops[0]).toMatchObject({
					state: "sent",
					source_hash: oldHash,
				});
				expect(await vault.read("y.md")).toBeNull();
				activeController.close();
				activeReconciliation.close();
				activeJournal = await DeviceJournal.open(storage);
				const restartedEngine = new TextApplyEngine(
					activeJournal,
					vault,
					remote,
					{ deviceName: "Test Device" },
				);
				activeReconciliation = new ReconciliationController(
					activeJournal,
					restartedEngine,
					vault,
					remote,
				);
				activeController = new PublicationController(
					activeJournal,
					vault,
					remote,
					{
						applyEngine: restartedEngine,
						now: () => 1_800_000_000_000,
						recoverPrecondition: (operation) =>
							activeReconciliation.recoverPrecondition(operation),
					},
				);
				await activeController.flush();
			} else {
				await activeController.flush();
				if (destination !== oldSource) await activeController.flush();
			}

			expect(feedReads).toBe(cursor === 2 && destination === oldSource ? 2 : 1);
			expect(activeJournal.snapshot().cursor).toBe(2);
			expect(await vault.read("x.md")).toBe(currentSource);
			expect(activeJournal.snapshot().base["x.md"]).toEqual({
				deleted: false,
				rev: 2,
				hash: currentHash,
			});
			const rejectedRename = activeJournal
				.snapshot()
				.attention.find(
					(item: { operation?: PendingOperation }) =>
						item.operation?.op === "rename",
				)?.operation;
			expect(rejectedRename).toMatchObject({ source_hash: oldHash });
			if (destination === oldSource) {
				expect(await vault.read("y.md")).toBeNull();
				expect(published).toEqual([]);
			} else {
				expect(await vault.read("y.md")).toBe(destination);
				expect(published).toEqual([
					{
						path: "y.md",
						text: destination,
						precondition: { kind: "absent" },
					},
				]);
			}
			expect(activeJournal.snapshot().pending_ops).toEqual([]);
			activeController.close();
			activeReconciliation.close();
		},
	);

	it("keeps sent payload and precondition immutable after a newer remote apply", async () => {
		let now = 1_800_000_000_000;
		const { controller, journal, remote, vault } = await openController(
			undefined,
			undefined,
			undefined,
			() => now,
		);
		const oldBase = "old confirmed text";
		await journal.setBase("note.md", {
			deleted: false,
			rev: 1,
			hash: await digestText(oldBase),
		});
		vault.files.set("note.md", "sent local bytes");
		vault.binaryFiles.set(
			"note.md",
			new TextEncoder().encode("sent local bytes"),
		);
		await controller.scan();
		remote.failure = new Error("Response was lost");
		await controller.flush();
		const sent = journal.snapshot().pending_ops[0];
		if (!sent) throw new Error("Expected a sent operation");
		const engine = new TextApplyEngine(
			journal,
			vault,
			{ read: async () => "new remote text" },
			{ deviceName: "Test Device" },
		);
		await engine.apply({
			seq: 5,
			op: "put",
			path: "note.md",
			etag: `"${epoch}.5"`,
			hash: await digestText("new remote text"),
			origin: "remote",
			at: 5,
		});
		now += 2_000;
		remote.failure = new SyncTransportError(412, "precondition_failed");

		await controller.flush();

		expect(remote.writes).toHaveLength(2);
		expect(remote.writes[0]).toMatchObject({
			key: sent.key,
			text: "sent local bytes",
			precondition: { kind: "match", epoch, rev: 1 },
		});
		expect(remote.writes[1]).toEqual(remote.writes[0]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(journal.snapshot().attention.at(-1)?.operation).toMatchObject({
			key: sent.key,
			state: "sent",
		});
		controller.close();
		engine.close();
	});

	it("keeps a lost sent payload immutable when a later scan sees another edit", async () => {
		let now = 1_800_000_000_000;
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const remote = new MemoryRemote();
		const { controller, journal } = await openController(
			storage,
			vault,
			remote,
			() => now,
		);
		vault.files.set("note.md", "first bytes");
		vault.binaryFiles.set("note.md", new TextEncoder().encode("first bytes"));
		await controller.scan();
		const original = journal.snapshot().pending_ops[0];
		if (!original) throw new Error("Expected a queued operation");
		remote.failure = new Error("Response was lost");
		await controller.flush();
		vault.files.set("note.md", "second bytes");
		vault.binaryFiles.set("note.md", new TextEncoder().encode("second bytes"));
		await controller.scan();

		const operations = journal.snapshot().pending_ops;
		expect(operations).toHaveLength(2);
		expect(operations[0]).toMatchObject({ key: original.key, state: "sent" });
		expect(await storage.readPayload(original.payload_ref)).toEqual(
			new TextEncoder().encode("first bytes"),
		);
		now += 2_000;
		await controller.flush();
		expect(remote.writes.map((write) => write.text)).toEqual([
			"first bytes",
			"first bytes",
			"second bytes",
		]);
		expect(remote.writes[0]?.key).toBe(remote.writes[1]?.key);
		expect(remote.writes.map((write) => write.precondition)).toEqual([
			{ kind: "absent" },
			{ kind: "absent" },
			{ kind: "match", epoch, rev: 1 },
		]);
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("reports the exact generated AC-30 final-state assertion", async () => {
		const action = createAc30CaseScripts("/Users/test").action;
		const start = action.indexOf("const observedType=");
		const end = action.indexOf("\n}finally{", start);
		expect(start).toBeGreaterThanOrEqual(0);
		expect(end).toBeGreaterThan(start);
		const finalAssertions = action.slice(start, end);
		const expectedHash = "expected-hash";
		const defaults = {
			callCount: 3,
			retryKey: "original-key",
			firstKey: "original-key",
			successorKey: "successor-key",
			retryPayloadMatchesOriginal: true,
			successorPayloadMatchesEdited: true,
			retryStatus: null,
			firstRevision: 1,
			retryRevision: 1,
			successorRevision: 2,
			retryReceiptETag: "same-etag",
			firstReceiptETag: "same-etag",
			successorPrecondition: { kind: "match", epoch: "epoch", rev: 1 },
			stateBefore: { epoch: "epoch" },
			authority: { deleted: false, rev: 2, hash: expectedHash },
			hashText: async () => expectedHash,
			editedText: "edited bytes",
			localText: "edited bytes",
			base: { deleted: false, rev: 2, hash: expectedHash },
			finalHash: expectedHash,
			finalState: {
				pending_ops: [],
				pending_apply: [],
				reconciliation: null,
				attention: [{}, {}, {}],
			},
		};
		const scenarios = [
			["AC30_ASSERT_FINAL_CALL_COUNT", { callCount: 2 }],
			["AC30_ASSERT_FINAL_RETRY_KEY", { retryKey: "other-key" }],
			["AC30_ASSERT_FINAL_SUCCESSOR_KEY", { successorKey: "original-key" }],
			[
				"AC30_ASSERT_FINAL_RETRY_PAYLOAD",
				{ retryPayloadMatchesOriginal: false },
			],
			[
				"AC30_ASSERT_FINAL_SUCCESSOR_PAYLOAD",
				{ successorPayloadMatchesEdited: false },
			],
			["AC30_ASSERT_FINAL_NO_422", { retryStatus: 422 }],
			["AC30_ASSERT_FINAL_FIRST_REVISION", { firstRevision: 2 }],
			["AC30_ASSERT_FINAL_RETRY_REVISION", { retryRevision: 2 }],
			["AC30_ASSERT_SUCCESSOR_REVISION", { successorRevision: 3 }],
			["AC30_ASSERT_FINAL_RETRY_ETAG", { retryReceiptETag: "other-etag" }],
			[
				"AC30_ASSERT_FINAL_PRECONDITION_KIND",
				{ successorPrecondition: { kind: "absent" } },
			],
			[
				"AC30_ASSERT_FINAL_PRECONDITION_EPOCH",
				{
					successorPrecondition: {
						kind: "match",
						epoch: "other-epoch",
						rev: 1,
					},
				},
			],
			[
				"AC30_ASSERT_FINAL_PRECONDITION_REVISION",
				{ successorPrecondition: { kind: "match", epoch: "epoch", rev: 2 } },
			],
			[
				"AC30_ASSERT_FINAL_AUTHORITY_LIVE",
				{ authority: { deleted: true, rev: 2, hash: expectedHash } },
			],
			[
				"AC30_ASSERT_FINAL_AUTHORITY_REVISION",
				{ authority: { deleted: false, rev: 3, hash: expectedHash } },
			],
			[
				"AC30_ASSERT_FINAL_AUTHORITY_HASH",
				{ authority: { deleted: false, rev: 2, hash: "other-hash" } },
			],
			["AC30_ASSERT_FINAL_LOCAL_TEXT", { localText: "other bytes" }],
			["AC30_ASSERT_FINAL_BASE_PRESENT", { base: undefined }],
			["AC30_ASSERT_FINAL_BASE_LIVE", { base: { deleted: true, rev: 2 } }],
			[
				"AC30_ASSERT_FINAL_BASE_REVISION",
				{ base: { deleted: false, rev: 3, hash: expectedHash } },
			],
			[
				"AC30_ASSERT_FINAL_BASE_HASH",
				{ base: { deleted: false, rev: 2, hash: "other-hash" } },
			],
			["AC30_ASSERT_FINAL_LOCAL_HASH", { finalHash: "other-hash" }],
			[
				"AC30_ASSERT_FINAL_PENDING_OPERATIONS",
				{ finalState: { ...defaults.finalState, pending_ops: [{}] } },
			],
			[
				"AC30_ASSERT_FINAL_PENDING_APPLIES",
				{ finalState: { ...defaults.finalState, pending_apply: [{}] } },
			],
			[
				"AC30_ASSERT_FINAL_RECONCILIATION",
				{ finalState: { ...defaults.finalState, reconciliation: {} } },
			],
			[
				"AC30_ASSERT_FINAL_ATTENTION_COUNT",
				{ finalState: { ...defaults.finalState, attention: [{}, {}, {}, {}] } },
			],
		] as const;
		const bindings = Object.keys(defaults)
			.map((key) => `const ${key}=__params[${JSON.stringify(key)}];`)
			.join("\n");
		const expectedObservations: Record<string, [unknown, unknown]> = {
			AC30_ASSERT_FINAL_CALL_COUNT: [3, 2],
			AC30_ASSERT_FINAL_RETRY_KEY: [true, false],
			AC30_ASSERT_FINAL_SUCCESSOR_KEY: [true, false],
			AC30_ASSERT_FINAL_RETRY_PAYLOAD: [true, false],
			AC30_ASSERT_FINAL_SUCCESSOR_PAYLOAD: [true, false],
			AC30_ASSERT_FINAL_NO_422: [true, false],
			AC30_ASSERT_FINAL_FIRST_REVISION: [1, 2],
			AC30_ASSERT_FINAL_RETRY_REVISION: [1, 2],
			AC30_ASSERT_SUCCESSOR_REVISION: [2, 3],
			AC30_ASSERT_FINAL_RETRY_ETAG: [true, false],
			AC30_ASSERT_FINAL_PRECONDITION_KIND: ["match", "absent"],
			AC30_ASSERT_FINAL_PRECONDITION_EPOCH: [true, false],
			AC30_ASSERT_FINAL_PRECONDITION_REVISION: [1, 2],
			AC30_ASSERT_FINAL_AUTHORITY_LIVE: [false, true],
			AC30_ASSERT_FINAL_AUTHORITY_REVISION: [2, 3],
			AC30_ASSERT_FINAL_AUTHORITY_HASH: [true, false],
			AC30_ASSERT_FINAL_LOCAL_TEXT: [true, false],
			AC30_ASSERT_FINAL_BASE_PRESENT: ["present", "absent"],
			AC30_ASSERT_FINAL_BASE_LIVE: [false, true],
			AC30_ASSERT_FINAL_BASE_REVISION: [2, 3],
			AC30_ASSERT_FINAL_BASE_HASH: [true, false],
			AC30_ASSERT_FINAL_LOCAL_HASH: [true, false],
			AC30_ASSERT_FINAL_PENDING_OPERATIONS: [0, 1],
			AC30_ASSERT_FINAL_PENDING_APPLIES: [0, 1],
			AC30_ASSERT_FINAL_RECONCILIATION: ["null", "object"],
			AC30_ASSERT_FINAL_ATTENTION_COUNT: [3, 4],
		};
		const observedCodes: unknown[] = [];
		for (const [code, overrides] of scenarios) {
			const hostScript = createCaseScript(
				"AC-30",
				`${bindings}\n${finalAssertions}`,
				"caseEvidence.cleanupRan=true;",
			);
			const run = new Function("__params", `return ${hostScript}`)({
				...defaults,
				...overrides,
			});
			const output = await run;
			const record = JSON.parse(output.slice("OAB8CASE:".length));
			observedCodes.push(record.failureReason);
			expect(record.caseEvidence.cleanupRan).toBe(true);
			const summary = safeCaseResult("AC-30", "controlled", record);
			expect(summary.ac30FinalAssertion).toEqual({
				code,
				expected: expectedObservations[code]?.[0],
				observed: expectedObservations[code]?.[1],
			});
			expect(JSON.stringify(summary)).not.toMatch(
				/original-key|successor-key|other-key|same-etag|other-etag|expected-hash|other-hash|edited bytes|other bytes|epoch/,
			);
		}
		expect(observedCodes).toEqual(scenarios.map(([code]) => code));
		const hostScript = createCaseScript(
			"AC-30",
			`${bindings}\n${finalAssertions}`,
			"",
		);
		const output = await new Function("__params", `return ${hostScript}`)(
			defaults,
		);
		expect(JSON.parse(output.slice("OAB8CASE:".length))).toMatchObject({
			status: "passed",
			cleanupStatus: "passed",
		});
	});

	it("runs generated AC-30 through persisted retry timing and preserves the successor revision", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_800_000_000_000);
		const storage = new MemoryStorage();
		/** Wakes the test after storage records retry state. Journal memory updates after this signal. */
		let markRetryPersisted = () => {};
		const retryPersisted = new Promise<void>((resolve) => {
			markRetryPersisted = resolve;
		});
		const writeState = storage.writeState.bind(storage);
		storage.writeState = async (state) => {
			await writeState(state);
			const pending = (state as { pending_ops?: PendingOperation[] })
				.pending_ops;
			if (pending?.some((operation) => operation.retry_at !== undefined))
				markRetryPersisted();
		};
		const vault = new MemoryVault();
		const writes: Array<{
			key: string;
			text: string;
			precondition: DevicePrecondition;
		}> = [];
		const commits: Array<{ rev: number; text: string }> = [];
		/** Wakes the test when the first mutation reaches the fake service. */
		let markFirstWrite = () => {};
		const firstWrite = new Promise<void>((resolve) => {
			markFirstWrite = resolve;
		});
		const idempotency = new Map<
			string,
			{
				text: string;
				precondition: DevicePrecondition;
				receipt: PublicationReceipt;
			}
		>();
		const serviceFiles = new Map<string, { rev: number; text: string }>();
		const remote: PublicationRemote = {
			readAuthority: async () => {
				throw new Error("Unexpected pinned read");
			},
			readCurrentAuthority: async (path) => {
				const file = serviceFiles.get(path);
				if (!file) throw new SyncTransportError(404, "not_found");
				return {
					deleted: false,
					text: file.text,
					epoch,
					rev: file.rev,
					hash: await digestText(file.text),
				};
			},
			put: async (path, text, precondition, key) => {
				if (writes.length === 0) markFirstWrite();
				writes.push({ key, text, precondition: structuredClone(precondition) });
				const prior = idempotency.get(key);
				if (prior) {
					if (
						prior.text !== text ||
						JSON.stringify(prior.precondition) !== JSON.stringify(precondition)
					)
						throw new SyncTransportError(422, "idempotency_mismatch");
					return structuredClone(prior.receipt);
				}
				const current = serviceFiles.get(path);
				if (
					(precondition.kind === "absent" && current) ||
					(precondition.kind === "match" &&
						(!current ||
							precondition.epoch !== epoch ||
							precondition.rev !== current.rev))
				)
					throw new SyncTransportError(412, "precondition_failed");
				const rev = (current?.rev ?? 0) + 1;
				const hash = await digestText(text);
				const receipt: PublicationReceipt = {
					status: current ? 200 : 201,
					path,
					etag: `"${epoch}.${rev}"`,
					seq: rev,
					size: new TextEncoder().encode(text).byteLength,
					hash,
					deleted: false,
				};
				serviceFiles.set(path, { rev, text });
				commits.push({ rev, text });
				idempotency.set(key, {
					text,
					precondition: structuredClone(precondition),
					receipt,
				});
				return structuredClone(receipt);
			},
			delete: async () => {
				throw new Error("Unexpected delete");
			},
			rename: async () => {
				throw new Error("Unexpected rename");
			},
		};
		const originalPut = remote.put;
		const journal = await DeviceJournal.open(storage);
		await journal.resetEpoch(epoch);
		await journal.setCursor(epoch, 0);
		const applyEngine = createApplyEngine(journal, vault, remote);
		const controller = new PublicationController(journal, vault, remote, {
			applyEngine,
			now: () => Date.now(),
			recoverPrecondition: async () => {},
		});
		const reconciliation = new ReconciliationController(
			journal,
			applyEngine,
			vault,
			{
				manifest: async () => ({
					epoch,
					head_seq: 0,
					next_page: null,
					entries: [],
				}),
				changes: async () => ({ epoch, head_seq: 0, entries: [] }),
				createText: async () => {
					throw new Error("Unexpected enrollment create");
				},
			},
		);
		await journal.recordAttention("oab-8.8/old-1.md", "retained attention");
		await journal.recordAttention("oab-8.8/old-2.md", "retained attention");
		await journal.recordAttention("oab-8.8/old-3.md", "retained attention");
		let desktopSync: DesktopSyncController;
		desktopSync = new DesktopSyncController({
			cycle: async () => {
				await reconciliation.resume();
				await controller.scan();
				await controller.flush();
				await reconciliation.replay();
			},
			onEvent: (event) => controller.observe(event),
			host: {
				setTimeout: (callback, delay) =>
					setTimeout(callback, delay) as unknown as number,
				clearTimeout: (handle) =>
					clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
				setInterval: (callback, delay) =>
					setInterval(callback, delay) as unknown as number,
				clearInterval: (handle) =>
					clearInterval(handle as unknown as ReturnType<typeof setInterval>),
			},
		});
		const target = "/Users/test/vaults/vaultwire-dev-2";
		const app = {
			vault: {
				adapter: { getBasePath: () => target },
				create: async (path: string, text: string) => {
					if (!(await vault.create(path, text))) throw new Error("Path exists");
					await desktopSync.observe({ type: "create", path });
					return { path };
				},
				modify: async (file: { path: string }, text: string) => {
					vault.files.set(file.path, text);
					await desktopSync.observe({ type: "modify", path: file.path });
				},
				read: async (file: { path: string }) => vault.read(file.path),
				getAbstractFileByPath: (path: string) =>
					vault.files.has(path) ? { path } : null,
			},
			plugins: {
				plugins: {
					vaultwire: {
						journal,
						composition: { publication: controller },
						desktopSync,
						sessionStatus: "connected",
						syncPaused: false,
					},
				},
			},
		};
		const originalText =
			"# AC-30 response-loss fixture\n\nOriginal immutable payload.\n";
		const scripts = createAc30CaseScripts("/Users/test");
		const hostScript = createCaseScript(
			"AC-30",
			scripts.action,
			scripts.cleanup,
		);
		try {
			const run = (
				new Function("app", `return ${hostScript}`) as (
					app: unknown,
				) => Promise<string>
			)(app);
			await firstWrite;
			await retryPersisted;
			for (let index = 0; index < 20; index += 1) {
				if (
					journal
						.snapshot()
						.pending_ops.some(
							(operation: PendingOperation) => operation.retry_at !== undefined,
						)
				)
					break;
				await Promise.resolve();
			}
			const firstOperation = journal
				.snapshot()
				.pending_ops.find(
					(operation: PendingOperation) => operation.state === "sent",
				);
			if (!firstOperation || firstOperation.retry_at === undefined)
				throw new Error("Expected the persisted retry deadline");
			const savedSentOperation = structuredClone(firstOperation);
			const savedPayload = await journal.readPayload(
				firstOperation.payload_ref,
				firstOperation.payload_hash,
			);
			expect(firstOperation.retry_at - Date.now()).toBe(2_000);
			expect(firstOperation.attempts).toBe(1);
			expect(savedPayload).toEqual(new TextEncoder().encode(originalText));
			await vi.advanceTimersByTimeAsync(1_999);
			expect(writes).toHaveLength(1);
			expect(
				journal
					.snapshot()
					.pending_ops.find(
						(operation: PendingOperation) =>
							operation.key === firstOperation.key,
					),
			).toEqual(savedSentOperation);
			await vi.advanceTimersByTimeAsync(1);
			const output = await run;
			const summary = JSON.parse(output.slice("OAB8CASE:".length));
			expect(summary).toMatchObject({
				status: "passed",
				failureStage: null,
				failureReason: null,
				cleanupStatus: "passed",
			});
			expect(remote.put).toBe(originalPut);
			expect(writes).toHaveLength(3);
			expect(writes[0]?.key).toBe(writes[1]?.key);
			expect(writes[2]?.key).not.toBe(writes[0]?.key);
			expect(writes.map((write) => write.text)).toEqual([
				"# AC-30 response-loss fixture\n\nOriginal immutable payload.\n",
				"# AC-30 response-loss fixture\n\nOriginal immutable payload.\n",
				"# AC-30 response-loss fixture\n\nOriginal immutable payload.\n\nLocal successor edit.\n",
			]);
			expect(writes.map((write) => write.precondition)).toEqual([
				{ kind: "absent" },
				{ kind: "absent" },
				{ kind: "match", epoch, rev: 1 },
			]);
			expect(commits.map((commit) => commit.rev)).toEqual([1, 2]);
			expect(commits[1]?.text).toContain("Local successor edit.");
			expect(journal.snapshot().pending_ops).toEqual([]);
			expect(
				journal.snapshot().base["oab-37/ac-30-response-lost-20261105-01.md"],
			).toMatchObject({
				deleted: false,
				rev: 2,
			});
		} finally {
			desktopSync.close();
			reconciliation.close();
			controller.close();
			journal.close();
			vi.useRealTimers();
		}
	});

	it("keeps a sent operation unresolved when close fences an in-flight receipt", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("note.md", "in flight bytes");
		await controller.scan();
		/** Releases the fake response only after controller close. */
		let releaseReceipt = () => {};
		/** Signals that the mutation request reached its pending response. */
		let markStarted = () => {};
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		remote.beforeReceipt = () =>
			new Promise<void>((resolve) => {
				releaseReceipt = resolve;
				markStarted();
			});

		const flushing = controller.flush();
		await started;
		controller.close();
		releaseReceipt();
		await expect(flushing).rejects.toThrow("Publication controller is closed");

		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			state: "sent",
			path: "note.md",
		});
		expect(journal.snapshot().base["note.md"]).toBeUndefined();
	});

	it("retains a sent operation when its receipt size does not match its payload", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("note.md", "size authority");
		await controller.scan();
		remote.receiptSizeOverride = 999;

		await controller.flush();

		expect(journal.snapshot().base["note.md"]).toBeUndefined();
		expect(journal.snapshot().pending_ops[0]).toMatchObject({
			state: "sent",
			attempts: 1,
		});
		controller.close();
	});

	it("retains a sent operation when its receipt hash does not match its payload", async () => {
		const { controller, journal, remote, storage, vault } =
			await openController();
		vault.files.set("note.md", "payload authority");
		await controller.scan();
		remote.receiptHashOverride = "d".repeat(64);

		await controller.flush();

		expect(journal.snapshot().base["note.md"]).toBeUndefined();
		const operation = journal.snapshot().pending_ops[0];
		expect(operation).toMatchObject({ state: "sent", attempts: 1 });
		expect(await storage.readPayload(operation?.payload_ref ?? "")).toEqual(
			new TextEncoder().encode("payload authority"),
		);
		controller.close();
	});

	it("does not replace a newer feed base when an older receipt returns", async () => {
		const { controller, journal, remote, vault } = await openController();
		vault.files.set("note.md", "local edit");
		await controller.scan();
		remote.beforeReceipt = () =>
			journal.setBase("note.md", {
				deleted: false,
				rev: 5,
				hash: "c".repeat(64),
			});

		await controller.flush();

		expect(journal.snapshot().base["note.md"]).toEqual({
			deleted: false,
			rev: 5,
			hash: "c".repeat(64),
		});
		expect(journal.snapshot().pending_ops).toEqual([]);
		controller.close();
	});

	it("delegates 412 recovery to the shared reconciler and retains sent evidence", async () => {
		let recoveryCalls = 0;
		const { controller, journal, remote, storage, vault } =
			await openController(
				undefined,
				undefined,
				undefined,
				undefined,
				async () => {
					recoveryCalls += 1;
				},
			);
		vault.files.set("note.md", "conflicted local text");
		await controller.scan();
		remote.failure = new SyncTransportError(
			412,
			"precondition_failed",
			null,
			null,
		);

		await controller.flush();

		const attention = journal.snapshot().attention.at(-1);
		expect(recoveryCalls).toBe(1);
		expect(journal.snapshot().pending_ops).toEqual([]);
		expect(attention).toMatchObject({
			path: "note.md",
			reason: "Local text met newer remote content",
			operation: { state: "sent", path: "note.md" },
		});
		const operation = attention?.operation;
		expect(operation).toBeDefined();
		if (operation) {
			expect(await storage.readPayload(operation.payload_ref)).toEqual(
				new TextEncoder().encode("conflicted local text"),
			);
		}
		controller.close();
	});

	it("persists bounded Retry-After eligibility across controller restart", async () => {
		const storage = new MemoryStorage();
		const vault = new MemoryVault();
		const remote = new MemoryRemote();
		let now = 1_800_000_000_000;
		const firstJournal = await DeviceJournal.open(storage);
		await firstJournal.resetEpoch(epoch);
		const first = new PublicationController(firstJournal, vault, remote, {
			applyEngine: createApplyEngine(firstJournal, vault, remote),
			now: () => now,
			recoverPrecondition: async () => {},
		});
		vault.files.set("note.md", "retry bytes");
		await first.scan();
		remote.failure = new SyncTransportError(503, "importing", null, "12");
		await first.flush();
		const sent = firstJournal.snapshot().pending_ops[0];
		expect(sent).toMatchObject({ attempts: 1, state: "sent" });
		first.close();

		const restartedJournal = await DeviceJournal.open(storage);
		const restarted = new PublicationController(
			restartedJournal,
			vault,
			remote,
			{
				applyEngine: createApplyEngine(restartedJournal, vault, remote),
				now: () => now,
				recoverPrecondition: async () => {},
			},
		);
		await restarted.flush();
		expect(remote.writes).toHaveLength(1);
		now += 12_000;
		await restarted.flush();
		expect(remote.writes).toHaveLength(2);
		expect(remote.writes[0]?.key).toBe(remote.writes[1]?.key);
		expect(remote.writes[0]?.text).toBe(remote.writes[1]?.text);
		restarted.close();
	});
});
