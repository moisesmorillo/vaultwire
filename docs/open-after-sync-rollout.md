# Open after sync rollout

The Worker page sends the production `vaultwire/open` action automatically. The HTTPS URL and fragment format stay unchanged. The user-selected native `obsidian://open` link remains available for older plugin versions.

## Release and verification

Plugin 1.2.1 added the sync-aware action in [PR #194](https://github.com/moisesmorillo/vaultwire/pull/194).
[PR #198](https://github.com/moisesmorillo/vaultwire/pull/198) enabled the action in the bridge. [PR #199](https://github.com/moisesmorillo/vaultwire/pull/199) released Worker 2.2.0.

For future changes to the bridge:

1. Merge the reviewed Worker change. Use the normal authorized Worker release and deployment workflows.
2. Verify that the public `/open` page sends exactly one `obsidian://vaultwire/open?file=` action for a valid target.
3. Verify that the user-selected link still uses `obsidian://open?file=` and retains the encoded path.
4. Check the deployed Content-Security-Policy against the served script and stylesheet bytes. Confirm that all other resource directives stay restrictive.
5. Use the [future physical iPhone verification](#future-physical-iphone-verification) procedure only with separate approval.

## Content security policy

The enabled script hash is `sha256-AHxh76dzAlPJXlRDXYChtmUObXLOzJMdsBtqfXn790o=`. It is the constant `OPEN_SCRIPT_SOURCE` in the page source. The stylesheet is the shared sheet of the `@vaultwire/ui` design system. The Worker calculates the stylesheet hash from the exact inline bytes, so no document holds that value. The page test calculates both hashes from served markup, checks the response policy, and compares the script hash with the value above.

## Rollback

Use a separate reviewed rollback change. Keep the current production activation unchanged until that change is approved.

1. In `apps/worker/src/transport/open-page.ts`, set `PLUGIN_ACTION_ENABLED` to `false`. Set `OPEN_SCRIPT_SOURCE` to `sha256-kxm0MgARmo/EPELd9Tn2SgrVzAFA4aqJhT9OtASZlGY=`. The stylesheet hash needs no change.
2. In `docs/spec.md` section 4.3, describe disabled mode as one automatic native `obsidian://open?file=` action. Keep the user-selected manual link on that native action. Update the active CSP script hash to the disabled script hash.
3. Update `apps/worker/test/open-page.test.ts` for disabled mode. For `#file=Folder%2FCaf%C3%A9%20Note.md`, expect exactly `obsidian://open?file=Folder%2FCaf%C3%A9%20Note.md`. Keep the manual link on that native URI, and make copy use the active native URI. Keep tests for nested paths, non-ASCII text, spaces, and literal percent signs. Preserve the original HTTPS fragment encoding.
4. Update `apps/worker/test/mcp-notes.test.ts` to expect the native automatic URI for the benign percent path. Keep its expected HTTPS URL and fragment unchanged.
5. Run the focused tests before release: `cd apps/worker && ../../node_modules/.bin/vitest run --config vitest.config.ts test/open-page.test.ts test/mcp-notes.test.ts`. The CSP test in `apps/worker/test/open-page.test.ts` must calculate both inline hashes from the served page. Set its `PINNED_SCRIPT_SOURCE` to the disabled hash. Confirm that the script hash matches the disabled hash and the full restrictive policy.
6. Run `bun run docs:check` and `bun run check`. Review the rollback diff and confirm that tests pass before creating a rollback release. A dry-run build does not prove deployment.
7. After an authorized rollback release and deployment, check the public `/open` page. Confirm one automatic native URI, the user-selected native link, the encoded target, and the deployed CSP.

The HTTPS URL, fragment format, encoded path, and native user-selected link stay unchanged during rollback.

## Physical iPhone result

On 2026-12-01, the owner checked the production HTTPS link on a physical iPhone with Worker 2.2.0 and plugin 1.2.1.
The owner closed Obsidian before MCP created the new note.
The first tap opened the exact note content without manual sync, a second tap, or the native fallback.

This result covers one cold start and one fresh note on this device and version pair.
It does not prove sync while Obsidian is suspended or success on other devices, versions, or note paths.

## Future physical iPhone verification

After deployment, ask for separate approval to create one note at a new exact path. Record the Worker and plugin versions.
On a physical iPhone, close Obsidian before MCP creates the approved note. Tap the deployed HTTPS link once to start Obsidian.
Pass the one-tap check only if the first tap opens the exact note content without manual sync.

If the first tap does not open the note, record a second tap on the same HTTPS link as a separate result. Also record whether the user-selected native `Open in Obsidian` link opens the note. A second tap or native fallback can show a recovery path, but it does not pass the one-tap check.
