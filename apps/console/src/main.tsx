/**
 * Entry of the owner console bundle. It mounts the application in the document that the Worker
 * serves.
 * @packageDocumentation
 */
import { createConsoleApi } from "@console/api";
import { App } from "@console/app";
import { render } from "preact";
import { config } from "zod";

// The schema library tests if it can compile a parser from text. The Content Security Policy of
// the document forbids that, and each test would be a policy violation. This turns the test off.
config({ jitless: true });

const root = document.getElementById("app");
if (root) render(<App api={createConsoleApi(fetch.bind(globalThis))} />, root);
