# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One owner who hosts Vaultwire on a personal Cloudflare account. The owner uses Obsidian on a Mac, an iPad and an iPhone, and connects AI agents (ChatGPT and other MCP clients) to the vault. The owner opens the console from each of those devices to check sync, approve a client, revoke access or get a backup.

The owner is the only user and is an expert. The interface needs no first-use guide. The most frequent jobs in the console are to approve or revoke access, and to do backups and maintenance.

## Product Purpose

Vaultwire keeps one Obsidian vault in step across the owner's devices and lets AI agents read, search and edit notes with the owner's consent. Success is that the owner trusts the vault state and can see and control every client that touches it.

## Positioning

Self-hosted sync with strict safety rules: each change is conditional on the exact revision that the device saw, absence never deletes, a stale revision never overwrites, and each conflict leaves two visible files. Agents get access only through a consent page behind Cloudflare Access.

## Operating Context

- Owner console in a browser, behind Cloudflare Access: clients and grants, measurements, backups, blob cleanup and agent memory.
- OAuth consent pages that the owner sees when a device or an agent asks for access.
- The settings tab of the Obsidian plugin, on desktop and on mobile.
- Public pages: the service home page and the page that opens a note in Obsidian.

## Capabilities and Constraints

- The Worker serves every page. No static asset hosting exists, so styles and scripts are part of the Worker bundle.
- Consent pages run no script. The note bridge allows one script, fixed by a hash in its Content Security Policy.
- The plugin keeps the native Obsidian settings controls and must not change the look of Obsidian or of other plugins.
- The interface shows only data that the server has. It never shows an invented metric, percentage or history.
- Interface text exists in English (the default) and Spanish, on each surface. The browser or Obsidian selects the language, and the owner can change it. A new language is one text file for each surface.
- Terms: vault, client, device, agent, grant, revision, conflict copy, coexistence mode.

## Brand Commitments

- Name: Vaultwire. Mark: three slanted strokes.
- Six themes: Nox, Nova, Argus, Alba, Rosé Pine and Rosé Pine Dawn. Nox with compact rings is the reference look.
- Visual references that the owner named: Apple interfaces, Linear, Raycast, the Cloudflare dashboard and Supabase.
- The owner rejected a generic dashboard look: identical cards, tag-style labels above headings and many badges.

## Evidence on Hand

- The approved interactive prototype (version 2) and its source, outside this repository.
- Screenshots of the console before the redesign: `docs/assets/screenshots/`.
- Product behavior: `docs/spec.md`.

## Product Principles

1. Truth before polish: show the real state, with its limits, or show nothing.
2. Safety is visible: a destructive or wide permission is clear before the owner approves it.
3. One look on every surface: console, consent and plugin share the same tokens.
4. Quiet by default: color marks state and selection, not decoration.
5. Each screen works on a phone, a tablet and a desktop.

## Accessibility & Inclusion

WCAG 2 AA contrast in every theme, complete keyboard use with a visible focus ring, touch targets of a comfortable size, and respect for `prefers-reduced-motion`. Glass surfaces stay readable without `backdrop-filter`.
