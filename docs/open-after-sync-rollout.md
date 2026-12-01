# Open after sync rollout

The Worker page now sends the production `vaultwire/open` action automatically. The HTTPS URL and fragment format stay unchanged. The user-selected native `obsidian://open` link remains available for older plugin versions. The plugin 1.2.1 release and Worker 2.1.1 are the rollout baselines.

## Release and verification

1. Keep the plugin version and action unchanged in this branch.
2. Merge the reviewed Worker change, then use the normal authorized Worker release and deployment workflows.
3. Verify the public `/open` page sends exactly one `obsidian://vaultwire/open?file=` action for a valid target.
4. Verify the user-selected link still uses `obsidian://open?file=` and retains the encoded path.
5. Check the deployed Content-Security-Policy against the served script and stylesheet bytes. Confirm that all other resource directives remain restrictive.
6. Record physical iPhone acceptance only after a separate approval for one new exact note path. Do not claim one-tap HTTPS success before the device result.

## Content security policy

The enabled script hash is `sha256-cSQe/Kv5TX1MJEg2DKvUsSe1fePIHU8CAVU2JHAg2a8=`. The stylesheet hash remains `sha256-f1ARwdz9yd8o33dbLxUlnKNDhLt96GPEOasUsgPtzzg=`. The page test calculates both hashes from the served markup and checks the response policy.

## Rollback

Set `PLUGIN_ACTION_ENABLED` to `false` in a reviewed Worker change. Recalculate the inline script hash from the served script. The prior disabled-mode script hash is `sha256-AWYb0V8QbW1wEGxpPOSDb0tgNYSUHjOv+CqepCFXbOE=`. Keep the existing stylesheet hash unless its bytes change. Run the Worker page tests and `bun run check`, then use the normal authorized Worker release and deployment workflows. Verify the deployed page and CSP. Keep the HTTPS URL, fragment contract, and native manual link unchanged.

## Acceptance boundary

Local source and test results do not prove deployment. A successful Worker build does not prove the public page or its headers changed. Physical iPhone acceptance remains pending until an approved test opens one fresh synced note from a new exact path. No vault access or note creation is part of this branch.
