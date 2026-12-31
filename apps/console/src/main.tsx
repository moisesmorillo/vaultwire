/**
 * Entry of the owner console bundle. It mounts the application in the document that the Worker
 * serves.
 * @packageDocumentation
 */
// This import must stay first: it configures the schema library before a schema exists.
import "@console/zod-config";
import { createConsoleApi } from "@console/api";
import { App } from "@console/app";
import { render } from "preact";

const root = document.getElementById("app");
if (root) render(<App api={createConsoleApi(fetch.bind(globalThis))} />, root);
