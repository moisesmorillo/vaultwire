# Memory package release

`packages/memory` builds one npm package, `vaultwire-memory`, from the three host packages. The
hosts get bundles only. The source packages stay private.

## Build

`bun run --filter '@vaultwire/memory' build` writes the package folder and the tarball to
`packages/memory/dist/`. The build fails before the tarball exists when the content check finds:

- a file that is not in the list of `src/layout.ts`, or a missing one,
- a path of the build machine, a token, a private key, an e-mail, an unknown host, a vault path or
  a task number,
- an import that is not a Node built-in module, or a dependency or a script in `package.json`,
- code of an npm package without its license in `THIRD_PARTY_NOTICES.md`.

`bun run check` runs the build, and then starts each part from the unpacked tarball.

## Check with the real hosts

Run this before you merge a release that changes the package layout, a manifest, the hooks or a
verified host version:

```sh
bun run --filter '@vaultwire/memory' check:hosts
```

It needs `claude`, `codex`, `pi` and `npm` on `PATH`. It needs no login and runs no model. Each host
gets a temporary home, so your plugins and settings do not change. CI does not run it.

The check builds two versions and serves them from a registry on loopback. It runs the install,
update and remove commands of the package README. A pass means:

| Host | Install and update | Remove |
|---|---|---|
| Claude Code | The exact version, and the MCP server connects | The plugin is gone |
| Codex | The exact version, the hooks wait for trust, and the MCP server lists both tools | The plugin is gone |
| Pi | The exact version, and the extension registers both tools | The package is gone |

A host that is not installed gives `skipped`. Any failure ends the command with exit code 1.

## Release flow

Release Please has a component `vaultwire-memory` for the path `packages`, without
`packages/protocol`. A commit that changes a memory package starts a release. A commit that changes
only the protocol does not, and goes out with the next one.

The release PR changes the version in `packages/memory/package.json` and in
`.agents/plugins/marketplace.json`. The build writes it in `package.json` and in both plugin
manifests of the npm package.

**The merge of the release PR publishes the package.** `release-please.yml` calls
`release-memory.yml` with the new tag:

1. The `build` job checks out the tag, runs `bun run check` and uploads the tarball.
2. The `publish` job gets that tarball and publishes it. It is the only job with the npm identity
   of the repository. It has no checkout and runs no repository code.

No npm token exists. npm trusts the GitHub identity of `release-please.yml`, the file that calls the
workflow, and adds the provenance statement.

If a job fails, rerun the failed jobs of that Release Please run. A rerun passes when npm already
has the same file, and fails when npm has another file for that version.

### What a user gets

- **Codex** updates the marketplace and the plugin when it starts. Its entry has an exact version,
  so other commits on `main` change nothing. Each release stops the memory hooks until the user
  trusts them again. Prefer few releases.
- **Claude Code** and **Pi** update when the user asks, or with the automatic update that the user
  turned on.

Codex can read the new version some minutes before npm has it. It then keeps the old version and
installs the new one at its next start (probe with 0.177.4).

### A bad version

npm never replaces a version. Release a fix as the next version, and run
`npm deprecate vaultwire-memory@<version> "<reason>"` for the bad one.

## First publish

npm can trust a repository only for a package that exists. So the owner publishes a placeholder
one time. Do steps 1 to 4 on one day, because the trust ends after two days without a publish.

1. `npm login`, with an account that has two-factor authentication.
2. In a checkout of `main`: `npm publish ./packages/memory/placeholder --access public`. This is
   public. Nobody can use the version number 0.0.0 again.
3. `npm trust github vaultwire-memory --file release-please.yml --repo moisesmorillo/vaultwire --allow-publish`
4. Merge the release PR of 0.1.0. Do not merge it before step 3, because the publish then fails.
5. On the access page of the package, select "Require two-factor authentication and disallow
   tokens".
