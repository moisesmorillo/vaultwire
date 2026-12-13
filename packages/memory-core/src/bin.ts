#!/usr/bin/env bun
/**
 * Bin file of the `vaultwire-memory` program in a checkout, where Bun resolves the workspace
 * aliases. Host packages bundle the same entry for Node with `bun build --target=node`.
 * @packageDocumentation
 */
import { main } from "@memory-core/main";

process.exitCode = await main(process.argv.slice(2));
