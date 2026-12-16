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
