/**
 * Local configuration, repository bindings and grant tokens. Configuration and bindings are
 * non-secret JSON in the config directory. Tokens live only in the secret store, keyed by the
 * binding ID, so no token reaches a file that a store helper writes.
 * @packageDocumentation
 */
import { join } from "node:path";
import {
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import { randomHexId } from "@memory-core/ids";
import type { MemoryRuntime } from "@memory-core/runtime";
import { z } from "zod";

/**
 * Adapter configuration: one random installation ID per user profile, and the service origin
 * that the last enrollment used, so a later enrollment needs no origin argument.
 */
const ConfigSchema = z
	.object({
		version: z.literal(1),
		installation_id: z.string().regex(/^[0-9a-f]{32}$/),
		origin: z.string().url().optional(),
	})
	.strict();

/** Adapter configuration as stored. */
export type MemoryConfig = z.infer<typeof ConfigSchema>;

/**
 * One repository binding: the owner-approved link of a common Git directory and its pinned
 * remote to one memory grant on one service origin. It holds no secret.
 */
const BindingSchema = z
	.object({
		binding_id: z.string().regex(/^[0-9a-f]{32}$/),
		origin: z.string().url(),
		common_dir: z.string().min(1),
		remote_name: z.literal("origin"),
		remote_key: z.string().min(1),
		raw_remote: z.string().min(1),
		client_id: z.string().min(1),
		scope_label: z.string().min(1),
		created_at: z.number().int().nonnegative(),
	})
	.strict();

/** One repository binding as stored. */
export type RepositoryBinding = z.infer<typeof BindingSchema>;

/** File of every binding of this user profile. */
const BindingsFileSchema = z
	.object({ version: z.literal(1), bindings: z.array(BindingSchema) })
	.strict();

/** Grant tokens of one binding, stored as one secret. `expires_at` is in Unix milliseconds. */
const TokensSchema = z
	.object({
		access_token: z.string().min(1),
		refresh_token: z.string().min(1),
		expires_at: z.number().int(),
		scope: z.array(z.string()),
		client_id: z.string().min(1),
		resource: z.string().url(),
	})
	.strict();

/** Grant tokens of one binding. */
export type StoredTokens = z.infer<typeof TokensSchema>;

/** Path of the configuration file. */
function configPath(runtime: MemoryRuntime): string {
	return join(runtime.directories.config, "config.json");
}

/** Path of the bindings file. */
function bindingsPath(runtime: MemoryRuntime): string {
	return join(runtime.directories.config, "bindings.json");
}

/** Read the configuration, and create it with a new installation ID when it is absent. */
export async function ensureConfig(
	runtime: MemoryRuntime,
): Promise<MemoryConfig> {
	return withFileLock(`${configPath(runtime)}.lock`, async () => {
		const current = await readPrivateJson(configPath(runtime), ConfigSchema);
		if (current) return current;
		const created: MemoryConfig = {
			version: 1,
			installation_id: randomHexId(runtime.random),
		};
		await writePrivateJson(configPath(runtime), created);
		return created;
	});
}

/** Store `origin` as the default service origin of later enrollments. */
export async function saveOrigin(
	runtime: MemoryRuntime,
	origin: string,
): Promise<void> {
	const config = await ensureConfig(runtime);
	await withFileLock(`${configPath(runtime)}.lock`, async () => {
		await writePrivateJson(configPath(runtime), { ...config, origin });
	});
}

/** Read every binding. An absent file gives an empty list. */
export async function listBindings(
	runtime: MemoryRuntime,
): Promise<RepositoryBinding[]> {
	return (
		(await readPrivateJson(bindingsPath(runtime), BindingsFileSchema))
			?.bindings ?? []
	);
}

/** Find the binding of one common Git directory, or `undefined`. */
export async function findBinding(
	runtime: MemoryRuntime,
	commonDir: string,
): Promise<RepositoryBinding | undefined> {
	return (await listBindings(runtime)).find(
		(binding) => binding.common_dir === commonDir,
	);
}

/** Find one binding by its ID, or `undefined`. */
export async function findBindingById(
	runtime: MemoryRuntime,
	bindingId: string,
): Promise<RepositoryBinding | undefined> {
	return (await listBindings(runtime)).find(
		(binding) => binding.binding_id === bindingId,
	);
}

/**
 * Change the bindings file under its lock. `change` receives the current list and returns the
 * new list. The file is replaced in one step.
 */
async function updateBindings(
	runtime: MemoryRuntime,
	change: (bindings: RepositoryBinding[]) => RepositoryBinding[],
): Promise<void> {
	await withFileLock(`${bindingsPath(runtime)}.lock`, async () => {
		const current =
			(await readPrivateJson(bindingsPath(runtime), BindingsFileSchema))
				?.bindings ?? [];
		await writePrivateJson(bindingsPath(runtime), {
			version: 1,
			bindings: change(current),
		});
	});
}

/** Add `binding`, and remove any earlier binding of the same common Git directory. */
export async function saveBinding(
	runtime: MemoryRuntime,
	binding: RepositoryBinding,
): Promise<void> {
	await updateBindings(runtime, (bindings) => [
		...bindings.filter((item) => item.common_dir !== binding.common_dir),
		binding,
	]);
}

/** Remove the binding with `bindingId`. Nothing happens when it is absent. */
export async function removeBinding(
	runtime: MemoryRuntime,
	bindingId: string,
): Promise<void> {
	await updateBindings(runtime, (bindings) =>
		bindings.filter((item) => item.binding_id !== bindingId),
	);
}

/** Read the tokens of one binding. A missing or unreadable secret gives `undefined`. */
export async function readTokens(
	runtime: MemoryRuntime,
	bindingId: string,
): Promise<StoredTokens | undefined> {
	const secret = await runtime.secrets.get(bindingId);
	if (secret === undefined) return undefined;
	try {
		const parsed = TokensSchema.safeParse(JSON.parse(secret));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

/** Store the tokens of one binding in the secret store. */
export async function saveTokens(
	runtime: MemoryRuntime,
	bindingId: string,
	tokens: StoredTokens,
): Promise<void> {
	await runtime.secrets.set(
		bindingId,
		JSON.stringify(TokensSchema.parse(tokens)),
	);
}

/** Delete the tokens of one binding. Returns whether a secret existed. */
export async function deleteTokens(
	runtime: MemoryRuntime,
	bindingId: string,
): Promise<boolean> {
	return runtime.secrets.delete(bindingId);
}
