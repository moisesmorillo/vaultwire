# Open after sync rollout

The HTTPS link keeps its current URL and native Obsidian handoff until the plugin release reaches devices. The Worker page stores the production plugin action behind `PLUGIN_ACTION_ENABLED = false`. Merge alone does not activate that action.

## Release order

1. Merge the plugin change while the Worker action flag stays `false`.
2. Use the normal Release Please and BRAT path to release the plugin. Do not create a separate ZIP.
3. Confirm the released plugin registers `vaultwire/open` and passes the exact-target action tests.
4. Ask the owner for separate, explicit approval to activate the Worker bridge. This task does not grant that approval.
5. Make a separate reviewed change that sets `PLUGIN_ACTION_ENABLED` to `true`. Keep the HTTPS link format, fragment validation, and visible native `obsidian://open` fallback unchanged.
6. Run the Worker page tests and `bun run check` on that change. Deploy only after separate explicit authorization.
7. Verify the page sends one automatic plugin-action URI and leaves the native URI as the user-selected older-client fallback.

## Rollback

Set `PLUGIN_ACTION_ENABLED` to `false` in a separate reviewed bridge change. Deploy that rollback only after explicit authorization. The existing HTTPS URL remains unchanged in either mode.

## Acceptance boundary

The plugin release, bridge activation, and Worker deployment are separate actions. No merge in this task activates the bridge or deploys the Worker. Physical acceptance remains pending until an authorized iPhone test opens a fresh synced note with one tap and no manual sync.
