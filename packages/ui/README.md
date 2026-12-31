# @vaultwire/ui

The Vaultwire design system. It holds the design tokens, the themes, the component styles and the icons that the Worker pages and the Obsidian plugin share. The package is private to this repository.

The styles are typed strings. No build step and no runtime dependency exist.

## Add a theme

1. Copy a file in `src/themes/`, for example `nox.ts`. Give the theme a kebab-case `id`, a `label`, a `scheme` and one lowercase `#rrggbb` value for each color role.
2. Import the theme in `src/themes/registry.ts` and add it to `THEMES`.
3. Run `bun run test` in this folder.

No component changes. The test `test/themes.test.ts` checks each registered theme for the complete set of color roles and for WCAG AA contrast. A theme that fails the contrast check does not merge.

## Color roles

| Role | Use |
| --- | --- |
| `bg` | Page background |
| `side` | Sidebar tint and hero gradient |
| `panel` | Raised surface: dialog, selected control |
| `fg` | Main text |
| `muted` | Secondary text |
| `accent` | Focus, selection and links |
| `info`, `highlight`, `success`, `warning`, `danger` | State colors, also used as text |

Each role becomes the custom property `--vw-<role>`. Hairlines and faint fills come from these roles through `color-mix`, so a theme does not define them.

## Bundles

| Export | Host |
| --- | --- |
| `CONSOLE_CSS` | The owner console. The theme is the `data-vw-theme` attribute of the root element. |
| `PAGES_CSS` | Pages without script: consent, home, note bridge, message page. |
| `renderPluginCss()` | The Obsidian plugin. Every rule is under `.vaultwire-ui`. No rule names a bare element. |

Without a `data-vw-theme` attribute, a web page uses Nox on a dark system and Alba on a light system.

## Lists

`src/components/lists.css.ts` holds the list pattern of the console: the row table (`.vw-table--rows`), the detail window (`.vw-dialog--detail`), the paging control (`.vw-paging`) and the metric cards (`.vw-metrics` in `.vw-metric-group`, with the caption `.vw-metric-caption`) with their help text (`.vw-tip`). `DESIGN.md` gives the rules. The token `--vw-cell-x` is the inline padding that the table cells and the paging control share.

`clientIcon` in `src/icons.ts` selects the icon of a client, and `clientForm` gives the form behind it. The kind from the server selects the agent and the application icon. The server has no fact for the form of a device, so a complete word of the device name selects phone, tablet or laptop. A name without such a word gets the neutral device icon. A brand that has phones and tablets is not such a word. Each surface that draws a client uses this one function.

## Rules for component styles

- Each class starts with `vw-`. Each state class starts with `is-`.
- A component holds no color literal. It reads colors through the tokens.
- Keep the fallback for a browser without `backdrop-filter` and the `prefers-reduced-motion` rule.

## Languages

`@vaultwire/ui` has the language registry (`LOCALES`), not the texts. Each surface owns a catalog.

```ts
import { defineCatalog, translate } from "@vaultwire/ui";

const TEXTS = defineCatalog(
	{ approve: "Approve access", greeting: "Hello, {name}" },
	{ es: { approve: "Aprobar acceso", greeting: "Hola, {name}" } },
);
translate(TEXTS, "es", "greeting", { name: "Ana" });
```

- `translate` gives plain text. Escape it for HTML, or use it as a text node.
- `negotiateLocale` selects the language from an `Accept-Language` header, for a page without script.
- The cookie `vw-locale` holds the language that the owner selected. The cookie `vw-theme` holds the theme.
- Each surface has a test that expects `catalogProblems(TEXTS)` to be empty.

To add a language, add one line to `LOCALES` in `src/i18n.ts`. The type check then names each catalog that needs the new texts.

## Rules from the design review

Tests keep these rules:

- A form control border uses `--vw-edge`, with a contrast of 3 or more with the surface around it.
- No blurred color glow without an offset. Use a neutral shadow for elevation.
- No halo that fades a theme color to transparent. The page background is plain.
