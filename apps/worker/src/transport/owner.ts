/**
 * Owner routes of the Worker: the console application at each page URL, the owner API, the
 * download of a completed export and the measurement JSON. Each route needs the owner session of
 * Cloudflare Access. The application reads and changes data only through the API, so this file
 * has no page renderer and no form route.
 * @packageDocumentation
 */
import type {
	BlobGcCleanup,
	BlobGcPreview,
	BlobGcReportConfirmation,
	BlobGcStatus,
	ExportListPage,
	ExportListPageRequest,
	ExportOperationResult,
	MeasurementHistoryRangeRequest,
	MeasurementHistoryResponse,
	MeasurementResponse,
	StorageUsage,
} from "@vaultwire/protocol";
import {
	EpochSchema,
	MeasurementResponseSchema,
	OwnerExportRequestSchema,
} from "@vaultwire/protocol";
import type { ClientRegistryGateway } from "@worker/application/clients";
import { readSlotCapacitySnapshot } from "@worker/application/read-budget";
import type { Env } from "@worker/env";
import { verifyOwnerAccess } from "@worker/infrastructure/auth/access";
import {
	apiRefusal,
	type OwnerApiGateways,
	registerOwnerApiRoutes,
} from "@worker/transport/owner-api";
import { registerOwnerMeasurementHistoryRoute } from "@worker/transport/owner-api-measurements";
import {
	type OwnerApiMemoryResolver,
	registerOwnerMemoryApiRoutes,
} from "@worker/transport/owner-api-memory";
import {
	type OwnerPreferencesResolver,
	registerOwnerPreferencesRoutes,
} from "@worker/transport/owner-api-preferences";
import {
	registerOwnerAppRoutes,
	serveOwnerApp,
} from "@worker/transport/owner-app";
import {
	isCanonicalOwnerOrigin,
	noStoreText,
} from "@worker/transport/owner-http";
import { Hono } from "hono";

/** Cap provider KV calls and registry RPCs, including CSRF, but not inner DO SQL. */
export const OWNER_CLEANUP_EXTERNAL_CALL_LIMIT = 48;

/** Resolve the authoritative registry for the configured canonical service vault. */
export type OwnerRegistryResolver = (
	env: Env,
	request: Request,
) => ClientRegistryGateway;

/** Resolve owner-only measurements from the host-selected Vault. */
export type OwnerMeasurementResolver = (
	env: Env,
	request: Request,
) => {
	/** Verify owner subject in the Vault before any measurement observation read. */
	readMeasurements(ownerSubject: string): Promise<MeasurementResponse | null>;
	/**
	 * Verify the owner subject in the Vault before the read of a range of measurement hours.
	 * Without this operation, the history route answers `503`.
	 */
	readMeasurementHistory?(
		ownerSubject: string,
		range: MeasurementHistoryRangeRequest,
	): Promise<MeasurementHistoryResponse | null>;
};

/** Resolve owner-only snapshot creation, listing, and streamed download capabilities. */
export type OwnerExportResolver = (
	env: Env,
	request: Request,
) => {
	/** Start or replay one timestamp-keyed export for the verified owner. */
	start(
		ownerSubject: string,
		createdAt: string,
	): Promise<ExportOperationResult | null>;
	/** List export outcomes without exposing private R2 object keys. */
	list(ownerSubject: string): Promise<readonly ExportOperationResult[] | null>;
	/**
	 * Give one page of export runs with each failed export and the completed totals.
	 * `null` for a subject that is not the configured owner.
	 */
	listPage(
		ownerSubject: string,
		request: ExportListPageRequest,
	): Promise<ExportListPage | null>;
	/** Stream a completed archive only for its exact completed owner record. */
	download(
		ownerSubject: string,
		epoch: string,
		createdAt: string,
	): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
};

/** Resolve owner-only preview, status, and bounded execution for blob collection. */
export type OwnerBlobGcResolver = (
	env: Env,
	request: Request,
) => {
	/** Measure reclaimable objects without changing durable marks. */
	preview(ownerSubject: string): Promise<BlobGcPreview | null>;
	/** Return durable phase and mark measurement for the verified owner. */
	status(ownerSubject: string): Promise<BlobGcStatus | null>;
	/**
	 * Start or advance one bounded confirmed collection batch. With `continueOnly`, it only
	 * advances an active run and never starts one. `confirm` holds the numbers of the unused
	 * files that the owner confirmed.
	 */
	collect(
		ownerSubject: string,
		continueOnly?: boolean,
		confirm?: BlobGcPreview,
	): Promise<BlobGcStatus | null>;
	/** Accept the current database after the cleanup guard refused it. Starts no run. */
	accept?(ownerSubject: string): Promise<BlobGcStatus | null>;
	/** Store that the owner confirmed the report `observed` of the automatic cleanup. */
	confirmReport?(
		ownerSubject: string,
		observed: BlobGcReportConfirmation,
	): Promise<BlobGcStatus | "blob_gc_report_changed" | null>;
	/** Read the cleanup facts and the storage use. `null` for another subject. */
	facts?(
		ownerSubject: string,
	): Promise<{ cleanup: BlobGcCleanup; usage: StorageUsage } | null>;
};

/** Resolve the owner-only reads of the vault changes from the configured Vault. */
export type OwnerActivityResolver = NonNullable<OwnerApiGateways["activity"]>;

/** One supported Accept range and its validated quality weight. */
interface OwnerAcceptRange {
	type: string;
	subtype: string;
	quality: number;
}

/** Parse complete media ranges and ignore malformed entries without widening them. */
function parseOwnerAccept(header: string | null): OwnerAcceptRange[] {
	if (!header?.trim()) return [];
	const ranges: OwnerAcceptRange[] = [];
	for (const entry of header.toLowerCase().split(",")) {
		const [mediaType = "", ...parameters] = entry.trim().split(";");
		const mediaParts = mediaType.trim().split("/");
		if (mediaParts.length !== 2) continue;
		const [type = "", subtype = ""] = mediaParts.map((part) => part.trim());
		const validMediaRange =
			(type === "*" && subtype === "*") ||
			(type !== "*" &&
				/^[!#$%&'+.^_`|~0-9a-z-]+$/.test(type) &&
				(subtype === "*" || /^[!#$%&'+.^_`|~0-9a-z-]+$/.test(subtype)));
		if (!validMediaRange) continue;
		let quality = 1;
		let qualitySeen = false;
		let valid = true;
		for (const parameter of parameters) {
			const [name = "", ...values] = parameter.trim().split("=");
			if (name.trim() !== "q") continue;
			const value = values.length === 1 ? values[0]?.trim() : undefined;
			if (
				qualitySeen ||
				value === undefined ||
				!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value)
			) {
				valid = false;
				break;
			}
			qualitySeen = true;
			quality = Number(value);
		}
		if (valid) ranges.push({ type, subtype, quality });
	}
	return ranges;
}

/** Apply media specificity before comparing the quality of one representation. */
function acceptedQuality(
	ranges: readonly OwnerAcceptRange[],
	candidate: "text/html" | "application/json",
): number {
	const [candidateType, candidateSubtype] = candidate.split("/");
	let bestSpecificity = -1;
	let bestQuality = 0;
	for (const range of ranges) {
		if (
			(range.type !== candidateType && range.type !== "*") ||
			(range.subtype !== candidateSubtype && range.subtype !== "*")
		)
			continue;
		const specificity = range.type === "*" ? 0 : range.subtype === "*" ? 1 : 2;
		if (specificity > bestSpecificity) {
			bestSpecificity = specificity;
			bestQuality = range.quality;
		} else if (specificity === bestSpecificity) {
			bestQuality = Math.max(bestQuality, range.quality);
		}
	}
	return bestQuality;
}

/** Resolve HTML only when its Accept quality exceeds JSON quality. */
function prefersMeasurementHtml(accept: string | null): boolean {
	const ranges = parseOwnerAccept(accept);
	return (
		acceptedQuality(ranges, "text/html") >
		acceptedQuality(ranges, "application/json")
	);
}

/**
 * Build the handler of every `/owner` route. Without `resolveMemoryOwner`, or when it gives
 * `null` for a request, the memory API and the memory page URLs answer 404. Without
 * `resolveActivity`, the activity routes answer 503. Without `resolvePreferences`, the
 * preference routes answer 503.
 */
export function createOwnerHandler(
	resolveRegistry: OwnerRegistryResolver,
	resolveMeasurements?: OwnerMeasurementResolver,
	resolveExports?: OwnerExportResolver,
	resolveBlobGc?: OwnerBlobGcResolver,
	resolveMemoryOwner?: OwnerApiMemoryResolver,
	resolveActivity?: OwnerActivityResolver,
	resolvePreferences?: OwnerPreferencesResolver,
): ExportedHandler<Env> {
	const app = new Hono<{ Bindings: Env }>();
	registerOwnerApiRoutes(app, {
		registry: resolveRegistry,
		measurements: resolveMeasurements,
		exports: resolveExports,
		blobGc: resolveBlobGc,
		activity: resolveActivity,
	});
	registerOwnerMeasurementHistoryRoute(app, resolveMeasurements);
	registerOwnerPreferencesRoutes(app, resolveRegistry, resolvePreferences);
	if (resolveMemoryOwner)
		registerOwnerMemoryApiRoutes(app, resolveRegistry, resolveMemoryOwner);
	// An unknown API route answers in JSON, as each other API route does.
	app.all("/owner/api/*", () => apiRefusal.notFound());
	registerOwnerAppRoutes(
		app,
		(env, request) => resolveMemoryOwner?.(env, request) != null,
	);
	app.get("/owner/exports/:epoch/:createdAt/download", async (context) => {
		const owner = await verifyOwnerAccess(context.req.raw, context.env);
		if (!owner) return noStoreText("Unauthorized", 401);
		if (!isCanonicalOwnerOrigin(context.req.raw, context.env))
			return noStoreText("Not found", 404);
		if (!resolveExports) return noStoreText("Unavailable", 503);
		const epoch = EpochSchema.safeParse(context.req.param("epoch"));
		const identity = OwnerExportRequestSchema.safeParse({
			created_at: context.req.param("createdAt"),
		});
		if (!epoch.success || !identity.success)
			return noStoreText("Not found", 404);
		try {
			const gateway = resolveExports(context.env, context.req.raw);
			const archive = await gateway.download(
				owner.subject,
				epoch.data,
				identity.data.created_at,
			);
			if (!archive)
				return noStoreText(
					"This packed export is no longer available. Return to /owner/exports to create a new export.",
					404,
				);
			return new Response(archive.body, {
				headers: {
					"cache-control": "no-store",
					"content-type": "application/zip",
					"content-length": String(archive.size),
					"content-disposition": `attachment; filename="packed-baseline-${epoch.data}-${identity.data.created_at.replace(/[:.]/g, "-")}.zip"`,
				},
			});
		} catch {
			return noStoreText("Unavailable", 503);
		}
	});

	/**
	 * The measurement JSON stays at this URL for scripts, and is the default answer. A browser
	 * that prefers HTML gets the console application, which shows the same measurements.
	 */
	app.get("/owner/measurements", async (context) => {
		const format = context.req.query("format");
		if (
			format === "html" ||
			(format !== "json" &&
				prefersMeasurementHtml(context.req.header("accept") ?? null))
		)
			return serveOwnerApp(context);
		const owner = await verifyOwnerAccess(context.req.raw, context.env);
		if (!owner) return noStoreText("Unauthorized", 401);
		if (!isCanonicalOwnerOrigin(context.req.raw, context.env))
			return noStoreText("Not found", 404);
		if (!resolveMeasurements) return noStoreText("Unavailable", 503);
		try {
			const gateway = resolveMeasurements(context.env, context.req.raw);
			const response = await gateway.readMeasurements(owner.subject);
			if (!response) return noStoreText("Forbidden", 403);
			const parsed = MeasurementResponseSchema.parse({
				...response,
				worker_isolate: readSlotCapacitySnapshot(),
			});
			return new Response(JSON.stringify(parsed), {
				headers: {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store",
				},
			});
		} catch {
			return noStoreText("Unavailable", 503);
		}
	});

	return app;
}
