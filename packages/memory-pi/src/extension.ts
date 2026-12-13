/**
 * Pi extension entry of Vaultwire memory. The package manifest names its bundle,
 * `dist/extension.js`, in `pi.extensions`.
 * @packageDocumentation
 */
import { defaultCore } from "@memory-pi/core";
import type { PiExtensionApi } from "@memory-pi/pi-api";
import { registerMemoryExtension } from "@memory-pi/register";

/**
 * Pi extension factory. It registers the memory handlers and tools and starts nothing. The first
 * event that needs the runtime builds it.
 */
export default function vaultwireMemory(pi: PiExtensionApi): void {
	registerMemoryExtension(pi, defaultCore);
}
