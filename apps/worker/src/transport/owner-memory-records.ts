/**
 * Routes of the owner record pages under `/owner/memory/records`, behind Cloudflare Access. These
 * are the only owner pages that show stored note text.
 * @packageDocumentation
 */
import type { MemoryRecordsView } from "@worker/application/memory-owner";
import type { Env } from "@worker/env";
import { verifyOwnerAccess } from "@worker/infrastructure/auth/access";
import {
	isCanonicalOwnerOrigin,
	noStoreText,
	ownerServiceMetadata,
} from "@worker/transport/owner-http";
import { renderMemoryRecordsPage } from "@worker/transport/owner-pages/memory-records";
import type { Hono } from "hono";

/** Record operations of the pages on the configured Vault. */
export interface OwnerMemoryRecordsGateway {
	/**
	 * Read the current records of one scope, a project ID or `general`. `null` for an unknown scope
	 * or when the subject is not the owner.
	 */
	readMemoryRecords(
		ownerSubject: string,
		scope: string,
	): Promise<MemoryRecordsView | null>;
}

/**
 * Headers of every page with record text. The policy stops each script and each load, also when an
 * escape is missing. `no-transform` stops the edge feature that rewrites e-mail addresses in HTML
 * with a script.
 */
const RECORD_PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store, no-transform",
	"content-security-policy":
		"default-src 'none'; script-src 'none'; object-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
	"x-content-type-options": "nosniff",
} as const;

/**
 * Register the record pages on the owner application.
 *
 * - `GET /owner/memory/records?scope=<project_id|general>`: the current records of one scope.
 * - `401` without an owner assertion, `404` for an unknown scope, another host or memory off, and
 *   `503` when the Vault fails.
 */
export function registerOwnerMemoryRecordRoutes(
	app: Hono<{ Bindings: Env }>,
	resolveRecords: (
		env: Env,
		request: Request,
	) => OwnerMemoryRecordsGateway | null,
): void {
	app.get("/owner/memory/records", async (context) => {
		const { req, env } = context;
		const owner = await verifyOwnerAccess(req.raw, env);
		if (!owner) return noStoreText("Unauthorized", 401);
		const memory = resolveRecords(env, req.raw);
		if (!memory || !isCanonicalOwnerOrigin(req.raw, env))
			return noStoreText("Not found", 404);
		try {
			const view = await memory.readMemoryRecords(
				owner.subject,
				req.query("scope") ?? "",
			);
			if (!view) return noStoreText("Not found", 404);
			return new Response(
				renderMemoryRecordsPage({ service: ownerServiceMetadata(env), view }),
				{ headers: RECORD_PAGE_HEADERS },
			);
		} catch {
			return noStoreText("Unavailable", 503);
		}
	});
}
