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

The enabled script hash is `sha256-cSQe/Kv5TX1MJEg2DKvUsSe1fePIHU8CAVU2JHAg2a8=`. The stylesheet hash remains `sha256-f1ARwdz9yd8o33dbLxUlnKNDhLt96GPEOasUsgPtzzg=`. The page test calculates both hashes from served markup and checks the response policy.

## Rollback

Use a separate reviewed rollback change. Keep the current production activation unchanged until that change is approved.

1. In `apps/worker/src/transport/open-page.ts`, set `PLUGIN_ACTION_ENABLED` to `false`. Restore the script hash in `PAGE_HEADERS` to `sha256-AWYb0V8QbW1wEGxpPOSDb0tgNYSUHjOv+CqepCFXbOE=`. Keep the stylesheet hash unless its bytes change.
2. In `docs/spec.md` section 4.3, describe disabled mode as one automatic native `obsidian://open?file=` action. Keep the user-selected manual link on that native action. Update the active CSP script hash to the disabled script hash.
3. Update `apps/worker/test/open-page.test.ts` for disabled mode. For `#file=Folder%2FCaf%C3%A9%20Note.md`, expect exactly `obsidian://open?file=Folder%2FCaf%C3%A9%20Note.md`. Keep the manual link on that native URI, and make copy use the active native URI. Keep tests for nested paths, non-ASCII text, spaces, and literal percent signs. Preserve the original HTTPS fragment encoding.
4. Update `apps/worker/test/mcp-notes.test.ts` to expect the native automatic URI for the benign percent path. Keep its expected HTTPS URL and fragment unchanged.
5. Run the focused tests before release: `cd apps/worker && ../../node_modules/.bin/vitest run --config vitest.config.ts test/open-page.test.ts test/mcp-notes.test.ts`. The CSP test in `apps/worker/test/open-page.test.ts` must calculate both inline hashes from the served page. Confirm that the script hash matches the disabled hash and the full restrictive policy.
6. Run `bun run docs:check` and `bun run check`. Review the rollback diff and confirm that tests pass before creating a rollback release. A dry-run build does not prove deployment.
7. After an authorized rollback release and deployment, check the public `/open` page. Confirm one automatic native URI, the user-selected native link, the encoded target, and the deployed CSP.

The HTTPS URL, fragment format, encoded path, and native user-selected link stay unchanged during rollback.

## Physical acceptance

After deployment, ask for separate approval to create one note at a new exact path. On a physical iPhone with plugin 1.2.1, cold-start Obsidian and tap the deployed HTTPS link once. Pass the one-tap check only if the fresh exact note opens after normal sync, without manual sync.

If the first tap does not open the note, record a second tap on the same HTTPS link as a separate result. Also record whether the user-selected native `Open in Obsidian` link opens the note. A second tap or native fallback can show a recovery path, but it does not pass the one-tap check. Do not claim one-tap HTTPS success until the first-tap result passes.

No vault access or note creation is part of this branch.
