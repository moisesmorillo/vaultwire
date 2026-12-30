# Plugin releases for BRAT

## Release flow

Release Please checks Conventional Commits on `main` and opens or updates a release PR for each changed component. The plugin component uses tag `vaultwire-v<version>`. Its PR updates `apps/plugin/package.json` and `manifest.json`.

The release workflow checks out the exact tag. It writes the compatibility entry from that tag's manifest before validation, build, and publication. The validator still requires the tag version to match `manifest.json`. The workflow uploads only `main.js`, `manifest.json` and `styles.css`. The build writes `styles.css` from the design system, and each of its rules is under the `.vaultwire-ui` class.

The publish job installs the pinned Bun toolchain on its own runner. On a retry, it compares existing release assets byte for byte with the checked assets. It skips matching assets, uploads missing assets, and stops if any existing asset differs. This lets a partial publish retry reach compatibility recording without replacing a published file.

After publication, the workflow fetches fresh `main` and writes the exact tag entry while preserving every other entry. The writer does not replace a conflicting entry for the same version. The workflow retries a rejected `main` push against fresh `main` up to three times. If branch policy still blocks the push, it opens a chore PR. An existing open chore PR for that version makes a rerun succeed without creating a duplicate.

If PR creation fails after the fallback branch push, a rerun validates and reuses that branch. It checks the branch map against its own parent map and checks that current `main` can add the release entry without conflict. Later compatibility entries on `main` do not invalidate a matching fallback branch. The workflow does not change that branch. If the branch contains unrelated changes or a different map from its parent, it stops and reports the conflict. A chore commit does not release a new plugin version. The workflow does not read a newer main manifest to derive an older tag's compatibility entry.

Only the Release Please workflow starts plugin publication, through `workflow_call` with the new tag. A tag push does not start the release workflow, so tag creation alone cannot publish assets or change `main`. The workflow checks the exact remote tag commit before it adds assets. To recover a failed publication, rerun the failed jobs of that Release Please run. Never move or reuse a published tag.

Release Please keeps the plugin and Worker versions in `.release-please-manifest.json` at their existing package paths. The root `last-release-sha` pin applies to both release components, and Release Please never ignores it. Remove the shared pin only after the first `vaultwire-v*` plugin release is published. A Worker-only release PR does not meet this condition. While the plugin has only legacy `ai-bridge-v*` tags, removing the pin can make Release Please use an older plugin baseline and replay earlier changes. The root configuration supports this setting. See the [manifest releaser guide](https://github.com/googleapis/release-please/blob/main/docs/manifest-releaser.md). The plugin workflow accepts only `vaultwire-v` tags. Existing `ai-bridge-v` tags and releases stay unchanged. The workflow token does not start another workflow from a Release Please tag or release. The same-run job performs the plugin build and asset upload instead.

Release Please updates `package.json` but cannot update the workspace versions in `bun.lock`. Its `json` updater rejects the trailing commas of the JSONC lockfile, and Bun removes the comment marker that the `generic` updater needs. So the `sync-release-lockfile` job in the Release Please workflow runs `bun install --lockfile-only --ignore-scripts` on each release branch that the run created or updated. It pushes one `build: sync workspace versions in bun.lock` commit when the lockfile changes. It makes up to three attempts, and each attempt starts from the current branch head. The push uses a lease, so it never recreates a deleted branch or replaces a newer head. This applies to plugin and Worker release PRs.

Merge a release PR only after the Release Please run that created or updated it is complete, the sync job included. Release PRs have no checks, so GitHub does not show this wait. If a release PR merges before the sync, the job writes a warning, and the `bun.lock` step of the Check workflow fails on `main`. A normal PR that commits the output of `bun install --lockfile-only` repairs it. The tag build does not run this step, so lockfile drift never blocks a published release.

The release workflow uses its token to push the chore commit or create the fallback chore PR. Repository settings must allow GitHub Actions to write contents and pull requests. The workflow does not use a release PR branch for compatibility data.

## Install from BRAT

BRAT installs releases from `moisesmorillo/vaultwire`. The plugin needs the Obsidian version in its manifest. In BRAT, add the repository as a beta plugin and select the required release if BRAT does not select it automatically. Enable Vaultwire after installation.

## Mobile trial gate

The mobile trial remains blocked until F4 completes and the owner approves OAB-11. Do not install this plugin on an iPhone or iPad for the trial before that approval. After approval, use only a separate copied vault for the mobile trial. An iCloud-synchronized real-vault plugin directory is not a safe mobile test target during F4.
