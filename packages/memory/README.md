# Vaultwire memory

Project memory for Claude Code, Codex and Pi. It stores short facts of a repository in your own
[Vaultwire](https://github.com/moisesmorillo/vaultwire) service, as Markdown notes in your
Obsidian vault. Before each prompt, it gives the agent the facts that match.

This package is part of the repository above. It is not related to other npm packages with a
similar name.

You need Node.js 20 or newer, Git, and the address of a Vaultwire service with memory turned on.

## Install

| Host | Command |
|---|---|
| Claude Code | `claude plugin install vaultwire-memory --marketplace moisesmorillo/vaultwire` |
| Codex | `codex plugin marketplace add moisesmorillo/vaultwire && codex plugin add vaultwire-memory@vaultwire` |
| Pi | `pi install npm:vaultwire-memory` |

Then start a new session. In Codex, open `/hooks` and trust the hooks of the plugin. Without this
trust, Codex does not run them. The hooks feature is on by default from Codex 0.124.0.

Then connect each repository. See the next section. Without it, memory does nothing.

## Connect a repository

At your first prompt in a repository, the host shows one command, such as
`npx -y vaultwire-memory@<version> enroll`. Run it in that repository:

1. The first time on a computer, it asks for the address of your service and stores it.
2. It opens the browser. Log in and approve the access to the memory of this project.

If the host has no browser, open the consent link on another device.
After approval, the browser tries to open a local page that does not load.
Paste that page's full address into the terminal on the host.

One enrollment serves the three hosts on that computer. Linked worktrees use it too.

## Move a repository to another host

Run `npx -y vaultwire-memory enroll` in the checkout with the new `origin` remote.
Check the host under **Repository** on the consent page and select the existing project.
The notes stay in that project. Its folder keeps its first name.

## Commands

| Command | Effect |
|---|---|
| `npx -y vaultwire-memory enroll` | Connect this repository |
| `npx -y vaultwire-memory status` | Show the connection, captures on this machine and import items that wait for your approval |
| `npx -y vaultwire-memory flush` | Send the facts that wait |
| `npx -y vaultwire-memory disconnect` | Remove the access of this repository |
| `npx -y vaultwire-memory native-memory status` | Show native memory settings. Use `off` or `on` instead of `status` to change them. |

## Use one memory

Run `npx -y vaultwire-memory native-memory off` to use only Vaultwire memory.
Claude Code stops automatic memory. Codex stops both memory generation and memory use.
Pi has no native memory. The command deletes no stored memories.

For Claude Code, the command sets `autoMemoryEnabled` to `false`. The Claude Code documents say that this
stops the memory files of the computer. They do not say what it does for memories in a Claude account.
Check `/memory` in Claude Code after the change.

Use `native-memory on` to restore native memory. Changes apply to new sessions.
Add `--host claude`, `--host codex` or `--host pi` to select one host.

## Import another memory

1. In the connected repository, use the `memory-import` skill. Name the source, such as Claude Code, Codex, supermemory or engram.
2. The agent reads the source and sends each durable fact to the owner for review with `memory_import`.
3. Check the counts and skipped items. Open `<service address>/owner/memory` and select **Import**.
4. Select a destination for each item and confirm publication. After publication, you can run `vaultwire-memory native-memory off`.

Nothing becomes memory before the owner confirms. Staged items expire after 24 hours.

## Update

| Host | Command |
|---|---|
| Claude Code | `claude plugin update vaultwire-memory@vaultwire` |
| Codex | Codex updates the plugin when it starts. To do it now: `codex plugin marketplace upgrade vaultwire` |
| Pi | `pi update --extensions` |

After each update, Codex stops the hooks until you trust them again with `/hooks`. This is a rule
of Codex for each plugin with hooks.

## Remove

| Host | Command |
|---|---|
| Claude Code | `claude plugin marketplace remove vaultwire` |
| Codex | `codex plugin remove vaultwire-memory@vaultwire && codex plugin marketplace remove vaultwire` |
| Pi | `pi remove npm:vaultwire-memory` |

The connection of a repository stays. To remove it also, run `disconnect` first.

## Two copies of the plugin

This can occur when you built the plugin from a checkout before. Keep one copy only. With two, the
hooks of both copies run, so each prompt makes two recalls.

| Host | How you see it | Remove the local copy |
|---|---|---|
| Claude Code | `claude plugin list` shows `vaultwire-memory` two times | `claude plugin marketplace remove vaultwire-local` |
| Codex | `codex plugin list` shows `vaultwire-memory` two times as installed | `codex plugin remove vaultwire-memory@vaultwire-local && codex plugin marketplace remove vaultwire-local` |
| Pi | Pi starts with the error `Tool "memory_propose" conflicts with` | `pi list`, and then `pi remove` with the path of the local copy |

Start a new session after it. The connection of your repositories stays.

## Data

- Before each prompt, the plugin sends filtered search words of the prompt to your Vaultwire
  service.
- After a shell command that fails with a new error, it sends public error names, and the paths,
  test names and error names of tracked files, from the failed output. It sends no other output
  text.
- Your service can send these words to Workers AI of Cloudflare, for the search by meaning. The
  plugin itself contacts your service only.
- Proposals need evidence from the session. During an import, the agent sends facts from the selected store without session evidence.
- The access token stays in the keychain of the system, or in a file that only your user can read.

The license is MIT. `THIRD_PARTY_NOTICES.md` has the licenses of the code in the bundles.
