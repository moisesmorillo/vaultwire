/**
 * Map one Pi session to the core session context.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import type { PiContext } from "@memory-pi/pi-api";
import type { SessionContext } from "@vaultwire/memory-core";

/**
 * Session key of one Pi session ID: `pi-` plus the first 32 hex digits of its SHA-256. Any
 * `--session-id` value gives a key that stays inside the sessions folder and matches the
 * protocol session ID shape. Two session IDs give two keys. The same session ID, for example
 * after `/resume`, gives the same key.
 */
export function sessionKeyOf(sessionId: string): string {
	const digest = createHash("sha256")
		.update(sessionId, "utf8")
		.digest("hex")
		.slice(0, 32);
	return `pi-${digest}`;
}

/**
 * Build the core session context of the current Pi session. Both the local session key and the
 * host session ID that the server receives are {@link sessionKeyOf} the Pi session ID, so the
 * server never receives a `--session-id` value as it is. `cwd` is the session working
 * directory. The function keeps no state.
 */
export function sessionContext(ctx: PiContext): SessionContext {
	const key = sessionKeyOf(ctx.sessionManager.getSessionId());
	return { sessionKey: key, hostSessionId: key, cwd: ctx.cwd };
}
