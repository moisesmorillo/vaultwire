import { execFileSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	open,
	rm,
	symlink,
	truncate,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	TRANSCRIPT_LINE_BYTES,
	TRANSCRIPT_MAX_BYTES,
	TRANSCRIPT_SCAN_BYTES,
	transcriptRecall,
} from "@memory-claude-code/transcript";
import { textFingerprint } from "@vaultwire/memory-core";
import { describe, expect, it } from "vitest";

/** Host session ID of the fixture transcript. */
const SESSION_ID = "4b713da3-66ac-4af1-acb3-e2b3f7705d48";

/**
 * One reference block in the format of the core `formatReference`, with one entry per pair of
 * condition and learning.
 */
function block(entries: Array<[string, string]>): string {
	return [
		"<vaultwire-memory-reference>",
		"This block holds reference data recalled from Vaultwire project memory.",
		...entries.map(([condition, learning], index) =>
			[
				`[${index + 1}] project demo id=m${index} etag=e${index}`,
				`condition: ${condition}`,
				`learning: ${learning}`,
			].join("\n"),
		),
		"</vaultwire-memory-reference>",
	].join("\n");
}

/**
 * Transcript line of a `UserPromptSubmit` `additionalContext`, in the shape that Claude Code
 * 2.1.346 writes (probe, 2026-12-13).
 */
function hookLine(text: string): string {
	return JSON.stringify({
		type: "attachment",
		attachment: {
			type: "hook_additional_context",
			content: [text],
			hookName: "UserPromptSubmit",
		},
		sessionId: SESSION_ID,
	});
}

/** Transcript line of an MCP tool result, in the shape of Claude Code 2.1.346 (probe). */
function toolResultLine(text: string): string {
	return JSON.stringify({
		type: "user",
		message: {
			role: "user",
			content: [
				{
					tool_use_id: "toolu_1",
					type: "tool_result",
					content: [{ type: "text", text }],
				},
			],
		},
		sessionId: SESSION_ID,
	});
}

/** New Claude Code config directory with an empty project folder. */
async function configDirectory() {
	const configDir = await mkdtemp(join(tmpdir(), "vw-claude-config-"));
	const project = join(configDir, "projects", "-repo");
	await mkdir(project, { recursive: true });
	return { configDir, project, path: join(project, `${SESSION_ID}.jsonl`) };
}

/** Read options with a clock that never passes the deadline. */
const inTime = { now: () => 0 };

/** A real system entry, not a mention of compaction in message text. */
const boundary = JSON.stringify({
	type: "system",
	subtype: "compact_boundary",
});

/** Put an old block and boundary outside the scan. Cut the next tagged line by `cut` bytes. */
async function largeRecall(lines: string[], cut = 10) {
	const { configDir, path } = await configDirectory();
	try {
		const file = await open(path, "w");
		try {
			const old = hookLine(block([["When old", "Old fact."]]));
			await file.write(`${boundary}\n${old}\n${old}\n`);
			const tail = `${lines.join("\n")}\n`;
			let remaining =
				TRANSCRIPT_SCAN_BYTES - Buffer.byteLength(`${old}\n${tail}`) + cut;
			const filler = `${JSON.stringify({ text: "x".repeat(65536) })}\n`;
			while (remaining > filler.length + 3) {
				await file.write(filler);
				remaining -= filler.length;
			}
			await file.write(`{}${" ".repeat(remaining - 3)}\n${tail}`);
		} finally {
			await file.close();
		}
		return await transcriptRecall(
			{ configDir, transcriptPath: path, sessionId: SESSION_ID },
			inTime,
		);
	} finally {
		await rm(configDir, { recursive: true });
	}
}

describe("transcriptRecall", () => {
	it("keeps only window blocks on both sides of compaction", async () => {
		const result = await largeRecall([
			hookLine(block([["When early", "Early fact."]])),
			boundary,
			toolResultLine(block([["When late", "Late fact."]])),
		]);
		expect(result.status === "read" && new Set(result.fingerprints)).toEqual(
			new Set(
				["When early", "Early fact.", "When late", "Late fact."].map(
					textFingerprint,
				),
			),
		);
	});

	it("keeps a complete block exactly at the window start", async () => {
		const result = await largeRecall([boundary], 0);
		expect(result.status === "read" && new Set(result.fingerprints)).toEqual(
			new Set(["When old", "Old fact."].map(textFingerprint)),
		);
	});

	it("drops the partial tagged line at the window start", async () => {
		expect(await largeRecall([boundary])).toEqual({
			status: "read",
			fingerprints: [],
		});
	});

	it.each([
		"{}",
		JSON.stringify({
			type: "user",
			subtype: "compact_boundary",
			message: boundary,
		}),
	])("refuses a window without a system boundary: %s", async (line) => {
		expect(await largeRecall([line])).toEqual({
			status: "refused",
			cause: "too_large",
		});
	});

	it("refuses malformed JSON inside a compacted window", async () => {
		expect(await largeRecall([boundary, "{bad"])).toEqual({
			status: "refused",
			cause: "unverified",
		});
	});
	it("gives the fingerprints of hook context blocks and memory_recall results", async () => {
		const { configDir, path } = await configDirectory();
		await writeFile(
			path,
			[
				JSON.stringify({ type: "queue-operation" }),
				hookLine(
					block([["When parseRemote fails", 'Check the "insteadOf" rule.']]),
				),
				JSON.stringify({ type: "user", message: { content: "plain text" } }),
				toolResultLine(block([["When the hook runs", "Read the transcript."]])),
				"",
			].join("\n"),
		);
		const result = await transcriptRecall(
			{ configDir, transcriptPath: path, sessionId: SESSION_ID },
			inTime,
		);
		expect(result.status).toBe("read");
		if (result.status !== "read") return;
		expect(new Set(result.fingerprints)).toEqual(
			new Set(
				[
					"When parseRemote fails",
					'Check the "insteadOf" rule.',
					"When the hook runs",
					"Read the transcript.",
				].map(textFingerprint),
			),
		);
	});

	it("ignores text outside a block and a partial last line", async () => {
		const { configDir, path } = await configDirectory();
		await writeFile(
			path,
			[
				JSON.stringify({ text: "condition: Not a block\nlearning: Nothing." }),
				hookLine(block([["When A", "Then B."]])).slice(0, 80),
			].join("\n"),
		);
		const result = await transcriptRecall(
			{ configDir, transcriptPath: path, sessionId: SESSION_ID },
			inTime,
		);
		expect(result).toEqual({ status: "read", fingerprints: [] });
	});

	it("reads lines across chunk borders", async () => {
		const { configDir, path } = await configDirectory();
		const filler = JSON.stringify({ text: "x".repeat(100_000) });
		await writeFile(
			path,
			[
				hookLine(block([["When early", "Early learning."]])),
				filler,
				filler,
				hookLine(block([["When late", "Late learning."]])),
				"",
			].join("\n"),
		);
		const result = await transcriptRecall(
			{ configDir, transcriptPath: path, sessionId: SESSION_ID },
			inTime,
		);
		expect(result.status === "read" && result.fingerprints).toEqual(
			expect.arrayContaining(
				["Early learning.", "Late learning."].map(textFingerprint),
			),
		);
	});

	it("gives missing for a transcript that does not exist yet", async () => {
		const { configDir, path } = await configDirectory();
		expect(
			await transcriptRecall(
				{ configDir, transcriptPath: path, sessionId: SESSION_ID },
				inTime,
			),
		).toEqual({ status: "missing" });
	});

	it("gives retry for a partial last line that holds a block, also across chunk borders", async () => {
		const { configDir, path } = await configDirectory();
		const whole = hookLine(block([["When A", "B."]]));
		await writeFile(
			path,
			`${whole}\n${hookLine(`${"z".repeat(70_000)}${block([["When C", "D."]])}`)}`,
		);
		expect(
			await transcriptRecall(
				{ configDir, transcriptPath: path, sessionId: SESSION_ID },
				inTime,
			),
		).toEqual({ status: "retry" });
		const early = await configDirectory();
		await writeFile(
			early.path,
			`${whole}\n${hookLine(`${block([["When C", "D."]])}${"z".repeat(70_000)}`)}`,
		);
		expect(
			await transcriptRecall(
				{
					configDir: early.configDir,
					transcriptPath: early.path,
					sessionId: SESSION_ID,
				},
				inTime,
			),
		).toEqual({ status: "retry" });
	});

	it("measures the deadline from the start of the read, and gives retry after it", async () => {
		const { configDir, path } = await configDirectory();
		const filler = JSON.stringify({ text: "x".repeat(100_000) });
		await writeFile(
			path,
			`${hookLine(block([["When A", "B."]]))}\n${filler}\n${filler}\n`,
		);
		const location = { configDir, transcriptPath: path, sessionId: SESSION_ID };
		expect(
			(await transcriptRecall(location, { now: () => 1_000_000 })).status,
		).toBe("read");
		let clock = 0;
		expect(
			await transcriptRecall(location, {
				now: () => (clock += 600),
				limitMs: 1_000,
			}),
		).toEqual({ status: "retry" });
	});

	it("refuses without a transcript path, with no_transcript", async () => {
		expect(
			await transcriptRecall(
				{ transcriptPath: undefined, sessionId: SESSION_ID },
				inTime,
			),
		).toEqual({ status: "refused", cause: "no_transcript" });
	});

	it("refuses a symlink, a FIFO, a folder, another name and a path outside the projects folder", async () => {
		const { configDir, project, path } = await configDirectory();
		const outside = join(configDir, `${SESSION_ID}.jsonl`);
		await writeFile(outside, `${hookLine(block([["When A", "B."]]))}\n`);
		await symlink(outside, path);
		const other = join(project, "0193b2c4-0000-7000-8000-000000000009.jsonl");
		await writeFile(other, "");
		const fifoConfig = await configDirectory();
		execFileSync("mkfifo", [fifoConfig.path]);
		const folderConfig = await configDirectory();
		await mkdir(folderConfig.path);
		const linked = await configDirectory();
		const elsewhere = await mkdtemp(join(tmpdir(), "vw-claude-elsewhere-"));
		await writeFile(
			join(elsewhere, `${SESSION_ID}.jsonl`),
			`${hookLine(block([["When A", "B."]]))}\n`,
		);
		await symlink(elsewhere, join(linked.configDir, "projects", "-linked"));
		const cases = [
			{ configDir, transcriptPath: path },
			{ configDir, transcriptPath: outside },
			{ configDir, transcriptPath: other },
			{ configDir: fifoConfig.configDir, transcriptPath: fifoConfig.path },
			{ configDir: folderConfig.configDir, transcriptPath: folderConfig.path },
			{
				configDir: linked.configDir,
				transcriptPath: join(
					linked.configDir,
					"projects",
					"-linked",
					`${SESSION_ID}.jsonl`,
				),
			},
		];
		for (const location of cases)
			expect(
				await transcriptRecall({ ...location, sessionId: SESSION_ID }, inTime),
			).toEqual({ status: "refused", cause: "unverified" });
	});

	it("refuses a file over the size cap with too_large", async () => {
		const { configDir, path } = await configDirectory();
		await writeFile(path, "");
		await truncate(path, TRANSCRIPT_MAX_BYTES + 1);
		expect(
			await transcriptRecall(
				{ configDir, transcriptPath: path, sessionId: SESSION_ID },
				inTime,
			),
		).toEqual({ status: "refused", cause: "too_large" });
	});

	it("refuses bad JSON in a candidate line and an over-long candidate line", async () => {
		const bad = await configDirectory();
		await writeFile(
			bad.path,
			`{"text": "<vaultwire-memory-reference>\n${hookLine("x")}\n`,
		);
		const long = await configDirectory();
		await writeFile(
			long.path,
			`${hookLine(`${block([["When A", "B."]])}${"y".repeat(TRANSCRIPT_LINE_BYTES)}`)}\n`,
		);
		for (const { configDir, path } of [bad, long])
			expect(
				await transcriptRecall(
					{ configDir, transcriptPath: path, sessionId: SESSION_ID },
					inTime,
				),
			).toEqual({ status: "refused", cause: "unverified" });
	});

	it("refuses more fingerprints than the cap", async () => {
		const { configDir, path } = await configDirectory();
		const entries: Array<[string, string]> = Array.from(
			{ length: 2_049 },
			(_, index) => [`When case ${index}`, `Learning ${index}.`],
		);
		await writeFile(path, `${toolResultLine(block(entries))}\n`);
		expect(
			await transcriptRecall(
				{ configDir, transcriptPath: path, sessionId: SESSION_ID },
				inTime,
			),
		).toEqual({ status: "refused", cause: "unverified" });
	});
});
