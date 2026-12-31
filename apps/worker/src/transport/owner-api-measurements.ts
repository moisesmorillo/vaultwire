/**
 * Measurement history route of the owner console API: the observations of a range of UTC hours.
 * The guards and the headers are those of `owner-api.ts`. The daily read `GET /measurements`
 * stays in that file and does not change.
 * @packageDocumentation
 */
import {
	type MeasurementHistoryRangeRequest,
	MeasurementHistoryResponseSchema,
	OWNER_API_PREFIX,
	OwnerMeasurementHistoryQuerySchema,
} from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	apiJson,
	apiRefusal,
	authorizeRead,
	guarded,
	queryMembers,
} from "@worker/transport/owner-api";
import type { Hono } from "hono";
import type { z } from "zod";

/**
 * Resolve the measurement reads of the configured Vault. A gateway without
 * `readMeasurementHistory` makes the history route answer `503`.
 */
export type OwnerMeasurementHistoryResolver = (
	env: Env,
	request: Request,
) => {
	/**
	 * Read the hours of a range after the Vault checks the subject. `null` when the subject is
	 * not the owner.
	 */
	readMeasurementHistory?(
		ownerSubject: string,
		range: MeasurementHistoryRangeRequest,
	): Promise<unknown | null>;
};

/**
 * Register `GET /measurements/history?from=&to=&clients=`. `from` and `to` are Unix millisecond
 * times at a whole UTC hour, `from` inclusive and `to` exclusive, with 1 through 720 hours
 * between them. `clients=1` adds the counts of each client of each hour, and then the range
 * holds at most 168 hours.
 *
 * The refusals are those of each owner read: `401` without a verified owner and `404` on
 * another host. A query that the schema refuses gives `400 invalid_form`. A subject that the
 * Vault refuses gives `403`. An absent or failed gateway gives `503`. The route writes nothing.
 */
export function registerOwnerMeasurementHistoryRoute(
	app: Hono<{ Bindings: Env }>,
	resolve?: OwnerMeasurementHistoryResolver,
): void {
	app.get(
		`${OWNER_API_PREFIX}/measurements/history`,
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			const gateway = resolve?.(call.env, call.request);
			if (!gateway?.readMeasurementHistory) return apiRefusal.unavailable();
			const members = queryMembers(call.request);
			if (!members) return apiRefusal.invalidForm();
			const query = OwnerMeasurementHistoryQuerySchema.safeParse(members);
			if (!query.success) return apiRefusal.invalidForm();
			const history = await gateway.readMeasurementHistory(
				call.owner,
				query.data,
			);
			if (!history) return apiRefusal.forbidden();
			return apiJson(
				MeasurementHistoryResponseSchema,
				history as z.input<typeof MeasurementHistoryResponseSchema>,
			);
		}),
	);
}
