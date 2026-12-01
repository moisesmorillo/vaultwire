# Open after sync rollout

The HTTPS link keeps its current URL and native Obsidian handoff until the plugin release reaches devices. The Worker page stores the production plugin action behind `PLUGIN_ACTION_ENABLED = false`. Merge alone does not activate that action. This task grants no approval to activate, release, or deploy the Worker change.

## Release order

1. Merge the plugin change while the Worker action flag stays `false`.
2. Use the normal Release Please and BRAT path to release the plugin. Do not create a separate ZIP.
3. Confirm the released plugin registers `vaultwire/open` and passes the exact-target action tests.
4. Ask the owner for separate, explicit approval for Worker release and deployment. This task grants no such approval.
5. Make a separate reviewed bridge change that sets `PLUGIN_ACTION_ENABLED` to `true`. Keep the HTTPS link format, fragment validation, and visible native `obsidian://open` fallback unchanged.
6. Recalculate the exact inline script hash in `apps/worker/src/transport/open-page.ts` and `docs/spec.md`. The disabled script hash is `sha256-AWYb0V8QbW1wEGxpPOSDb0tgNYSUHjOv+CqepCFXbOE=`. The enabled script hash is `sha256-cSQe/Kv5TX1MJEg2DKvUsSe1fePIHU8CAVU2JHAg2a8=`. Recheck the stylesheet hash if its bytes change.
7. Run the Worker page tests and `bun run check` on that change. A Worker release can call `.github/workflows/deploy.yml` through `.github/workflows/release-please.yml`. Treat Worker release and deployment as one authorized operation. Do not create or merge that release without explicit deployment approval.
8. Verify the page sends one automatic plugin-action URI and leaves the native URI as the user-selected older-client fallback.

## Rollback

Set `PLUGIN_ACTION_ENABLED` to `false` in a separate reviewed bridge change. Restore the disabled script hash in `apps/worker/src/transport/open-page.ts` and `docs/spec.md`, then rerun page tests and `bun run check`. A Worker release can call the deployment workflow. Get separate explicit release and deployment approval before creating or merging the rollback release. The existing HTTPS URL remains unchanged in either mode.

## Acceptance boundary

The plugin release, bridge activation, and Worker deployment are separate actions. No merge in this task activates the bridge or deploys the Worker. Physical acceptance remains pending until an authorized iPhone test opens a fresh synced note with one tap and no manual sync.
