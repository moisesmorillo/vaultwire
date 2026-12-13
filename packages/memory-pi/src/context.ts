/**
 * Map one Pi context to the core session context.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import type { PiContext } from "@memory-pi/pi-api";
import type { SessionContext } from "@vaultwire/memory-core";

/** Host session ID shape that the memory protocol accepts. */
const HOST_SESSION_ID = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Build the core session context of the current Pi session.
 *
 * - `sessionKey` is `pi-` plus the first 32 hex digits of the SHA-256 of the Pi session ID. A
 *   `--session-id` value with `/`, `..` or any length can never name a file outside the
 *   sessions folder, and two session IDs give two keys.
 * - `hostSessionId` is the Pi session ID when the protocol accepts its shape (a UUID does),
 *   else the session key.
 * - `cwd` is the session working directory.
 *
 * The function keeps no state. A new, resumed or forked session gives a new context at its
 * next event.
 */
export function sessionContext(ctx: PiContext): SessionContext {
	const sessionId = ctx.sessionManager.getSessionId();
	const digest = createHash("sha256")
		.update(sessionId, "utf8")
		.digest("hex")
		.slice(0, 32);
	const sessionKey = `pi-${digest}`;
	return {
		sessionKey,
		hostSessionId: HOST_SESSION_ID.test(sessionId) ? sessionId : sessionKey,
		cwd: ctx.cwd,
	};
}
