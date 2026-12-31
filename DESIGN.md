---
name: Vaultwire
description: One quiet glass interface for a self-hosted vault, on the console, the consent pages and the Obsidian plugin.
colors:
  bg: "#05111e"
  side: "#0b3450"
  panel: "#102435"
  fg: "#edf5ff"
  muted: "#9eb4c9"
  accent: "#72e2f9"
  info: "#72e2f9"
  highlight: "#c5a6ff"
  success: "#70e5c2"
  warning: "#ffc48c"
  danger: "#ffacae"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, Segoe UI, Arial, sans-serif"
    fontSize: "clamp(29px, 2.8vw, 43px)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.048em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, Segoe UI, Arial, sans-serif"
    fontSize: "clamp(20px, 1.75vw, 26px)"
    fontWeight: 700
    letterSpacing: "-0.035em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, Segoe UI, Arial, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    letterSpacing: "-0.02em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, Segoe UI, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "-0.012em"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, Segoe UI, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace"
    fontSize: "13px"
    lineHeight: 1.55
rounded:
  sm: "8px"
  md: "10px"
  lg: "16px"
  xl: "22px"
  side: "32px"
spacing:
  tap: "44px"
  control: "12px"
  section: "28px"
components:
  button:
    rounded: "{rounded.md}"
    padding: "9px 12px"
  button-primary:
    backgroundColor: "{colors.fg}"
    textColor: "{colors.bg}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-primary-hover:
    backgroundColor: "{colors.accent}"
  button-danger:
    textColor: "{colors.danger}"
    rounded: "{rounded.md}"
  button-icon:
    size: "{spacing.tap}"
    padding: "10px"
  input:
    textColor: "{colors.fg}"
    rounded: "{rounded.md}"
    padding: "12px"
  dialog:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.fg}"
    rounded: "{rounded.lg}"
    padding: "23px"
    width: "min(490px, 94vw)"
  toast:
    backgroundColor: "{colors.fg}"
    textColor: "{colors.bg}"
    padding: "10px 18px"
---

# Design System: Vaultwire

The source of each value in this document is `packages/ui` (package `@vaultwire/ui`). The frontmatter holds the Nox theme, which is the reference look. When this document and the code differ, the code is correct and this document needs a change.

## Overview

**Creative North Star: "The Quiet Instrument"**

Vaultwire is an instrument that one expert owner reads. It shows the state of a vault and of each client that touches it. The surfaces are dark glass on a plain page, with thin hairlines and one accent color.

Color marks a state or a selection. It does not decorate. The owner rejected a generic dashboard look. The system has no grid of identical cards as a page structure, no tag-style label above a heading and no row of badges.

Three surfaces use the same tokens:

- The owner console: `apps/console`.
- The pages without script of the Worker: `apps/worker/src/transport/pages/`.
- The settings of the Obsidian plugin: `apps/plugin/src/ui/`.
 A theme changes the eleven color roles and nothing else. Type, radius, spacing and motion are the same in each theme.

**Key Characteristics:**

- Glass surfaces with a hairline border, on a plain page background.
- One accent for focus, selection and links. Five state colors that also work as text.
- System fonts. Tight tracking on headings, tabular numbers in data.
- A touch target of 44 px and a visible focus ring on each control.
- Each interface text exists in English and in Spanish.

## Colors

Each theme gives one lowercase `#rrggbb` value for each of eleven roles. Each role becomes the custom property `--vw-<role>`.

### Roles

| Role | Use |
| --- | --- |
| `bg` | Page background |
| `side` | Sidebar tint and the hero gradient |
| `panel` | Raised surface: dialog, selected control |
| `fg` | Main text. Also the fill of the primary button |
| `muted` | Secondary text, and the source of the control border |
| `accent` | Focus ring, selection, links |
| `info`, `highlight`, `success`, `warning`, `danger` | State colors, also used as text on `bg` and `panel` |

### Themes

| Theme | Scheme | `bg` | `panel` | `fg` | `muted` | `accent` | `danger` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Nox | dark | `#05111e` | `#102435` | `#edf5ff` | `#9eb4c9` | `#72e2f9` | `#ffacae` |
| Nova | dark | `#120f21` | `#281e3b` | `#f8f3ff` | `#bdb2cf` | `#ccafff` | `#ffacae` |
| Argus | dark | `#061815` | `#102e28` | `#ecfff8` | `#a3bfb6` | `#72edba` | `#ffb5b7` |
| Alba | light | `#f3f8fd` | `#ffffff` | `#142938` | `#455f72` | `#006881` | `#98303d` |
| Rosé Pine | dark | `#191724` | `#26233a` | `#e0def4` | `#b8b4d1` | `#ebbcba` | `#f4adc1` |
| Rosé Pine Dawn | light | `#faf4ed` | `#fffaf3` | `#504c66` | `#5f5c77` | `#974362` | `#982f51` |

The complete values are in `packages/ui/src/themes/`. Without a selected theme, a web page uses Nox on a dark system and Alba on a light system. The plugin uses Nox until the owner selects a theme.

### Derived tokens

A theme does not define these. The token sheet mixes them from the roles.

- **Hairline** (`--vw-hair`): `fg` at 14 percent. Each divider and each glass border.
- **Edge** (`--vw-edge`): `muted` at 72 percent. The border of each form control.
- **Wash** (`--vw-wash`): `fg` at 6 percent. Hover fill and faint surface.
- **Ice** (`--vw-ice`): `accent` at 12 percent. Selected fill and glass tint.
- **Light and dark steps** (`--vw-light-N`, `--vw-dark-N`): white and black at N percent, for sheen and shadow.

### Named Rules

**The No Literal Rule.** A component style holds no color literal. It reads each color through a token, so a theme controls each color. `packages/ui/test/bundles.test.ts` fails on a literal.

**The Text Contrast Rule.** In each theme, each text color meets WCAG AA (4.5) on `bg`, on `panel` and on glass. A state tint behind text of the same state stays at 10 percent or below. `packages/ui/test/themes.test.ts` measures it.

**The Edge Rule.** The border of a form control uses `--vw-edge` and has a contrast of 3 or more with the surface around it.

### Add a theme with a pull request

1. Copy a file in `packages/ui/src/themes/`, for example `nox.ts`.
2. Set a kebab-case `id`, a `label` and a `scheme` (`dark` or `light`).
3. Set one lowercase `#rrggbb` value for each of the eleven roles, and the two `swatch` colors of the menu preview.
4. Import the theme in `packages/ui/src/themes/registry.ts` and add it to `THEMES`. The position in the list is the position in the appearance menu.
5. Run `bun run test` in `packages/ui`.
6. Run `bun run check` at the root before the pull request.

`test/themes.test.ts` checks the complete set of roles, the identifier and WCAG AA contrast. A theme below the limit does not merge. A short or named color (`#fff`, `white`) also fails, because the contrast math needs six hex digits.

No component changes, and no surface needs an edit. The console and the static pages get each registered theme from `CONSOLE_CSS` and `PAGES_CSS`. The plugin gets it from `renderPluginCss()`.

Each surface selects a theme with the `data-vw-theme` attribute on its root element. The appearance menus of the console and of the plugin read `THEMES`.

## Typography

**Sans font:** the system font of the device (`-apple-system`, then Inter, Segoe UI, Arial). The interface looks native on a Mac, an iPhone and an iPad, and loads no font file.

**Mono font:** the system monospace font (`ui-monospace`, SF Mono, Consolas). It marks a time, an identifier, a path and a line of note text.

### Hierarchy

- **Display** (700, `clamp(29px, 2.8vw, 43px)`, line height 1.15, tracking -0.048em): the one heading of a page. It is 27 px at 700 px and below, and 24 px at 370 px and below.
- **Headline** (700, `clamp(20px, 1.75vw, 26px)`, tracking -0.035em): a section of a page. 18 px at 700 px and below.
- **Title** (700, 17 px, tracking -0.02em): a panel, a dialog, an empty state.
- **Body** (400, 15 px, line height 1.45, tracking -0.012em): default text. Table text is 14 px.
- **Label** (400, 13 px, color `muted`): a field label, a column head, a secondary line. The smallest step is 12 px.
- **Mono** (13 px, line height 1.55): data that the owner compares character by character.

Prose has a maximum line of 72 characters (`.vw-prose`). A number in a table uses tabular figures. A text field uses 16 px, so a phone does not zoom on focus.

## Layout

The console has a fixed glass sidebar (`clamp(212px, 17.5vw, 274px)`) and one content column with a maximum width of 1550 px. The page padding is `clamp(24px, 3vw, 58px)`.

### Breakpoints

| Width | Change |
| --- | --- |
| 1050 px and below | The sidebar becomes a drawer |
| 700 px and below | Page padding 16 px, header 56 px, smaller headings, stat grids in two columns. A row table shows each row as a card of two lines, a metric group shows an even count of cards in two columns and an odd count in one column of compact cards, and a detail window fills the screen |
| 370 px and below | The smallest heading sizes |

Some screens add 1180, 860, 740 and 480 px for their own grids. Where a control shows only on hover, a coarse pointer gets the rules of a narrow window.

The reviews of the first release measured each screen at 390, 430, 768, 834, 1024, 1280, 1440 and 1920 px.

### Named Rules

**The Stacked Table Rule.** On a phone a table uses `.vw-table--stack`. Each row becomes a block, the head stays for a screen reader only, and each cell names itself with `data-label`. Do not hide a column with `display: none` to make a table fit.

**The Row Card Rule.** A list whose rows open a detail uses `.vw-table--rows`. A click on each part of a row opens its detail. The row is one Tab stop, and Enter opens the detail. The row keeps one real link for assistive technology, and a control inside the row does only its own action. On a phone each row is a card of two lines. Line 1 has the icon, the name and the end cell (`.vw-cell-end`), which holds the state. Line 2 has the facts (`.vw-fact`) in small text with a dot between two facts. No label shows before a cell. The head and a hidden label in each cell (`.vw-cell-label`) stay for a screen reader. Do not remove a column on a phone.

**The Detail Window Rule.** The detail of a list row opens in a modal window (`.vw-dialog--detail`), not in a column beside the list. On a desktop the window is wide and in the center. On a phone it fills the screen. Escape and a click on the backdrop close it, and the focus goes back to the row. The URL keeps the open item.

**The Metric Card Rule.** The metrics above a table are a group of cards of equal width and equal height (`.vw-metrics`). The group does not share a rule with the table. A note about the scope of the metrics is the caption of the group. The paging control and the table cells use the `cell-x` token for their text edge.

**The Whole Word Rule.** A table cell breaks between words (`overflow-wrap: break-word`). Only an identifier breaks at any character: `code`, `.vw-wrap` and the small line of `.vw-cell-main`. A table button does not wrap.

## Elevation & Depth

Depth comes from glass, not from a heavy shadow. A raised surface has a hairline border and a faint gradient of `wash` over `ice`. It also has an inner top sheen and a blur of 24 px behind it. Each blurred surface also has a solid background, so it stays readable without `backdrop-filter`.

### Shadow Vocabulary

- **Glass** (`inset 0 1px 0 var(--vw-light-9), 0 8px 28px var(--vw-dark-3)`): a panel in the page.
- **Dialog** (`inset 0 1px 0 var(--vw-light-9), 0 30px 80px var(--vw-dark-33)`): a layer above the page. Its backdrop is black at 45 percent with a blur of 7 px.
- **Sidebar** (`inset -2px 0 5px var(--vw-light-9), inset -1px 0 1px var(--vw-light-26), 6px 0 26px var(--vw-dark-7)`): the one lit edge of the frame.
- **Selected segment** (`0 1px 4px var(--vw-dark-13), inset 0 0 0 1px var(--vw-hair)`): the pressed option of a segmented control.

### Named Rules

**The Neutral Shadow Rule.** A shadow is black or white at a low opacity, with an offset. No blurred color glow without an offset, and no halo that fades a theme color to transparent. The page background is plain.

## Shapes

Corners are soft and grow with the size of the surface. The steps are 8 px for a small part, 10 px for a control, 16 px for a panel or a dialog, and 22 px for a large surface. The outer edge of the sidebar uses 32 px. A chip and a switch are full pills.

A border is one hairline. A device row or a card has no colored divider on one side. Status uses a 6 px dot before the text, in the color of the state.

The mark is three slanted strokes. Icons are inline SVG at 20 px, drawn with `currentColor`.

## Components

Each class starts with `vw-`. Each state class starts with `is-`. State also comes from ARIA attributes (`aria-pressed`, `aria-checked`, `aria-current`), so the look and the accessible state cannot differ.

### Buttons

Quiet by default: a plain button has no fill and no border.

- **Default** (`.vw-btn`): padding 9 px 12 px, radius 10 px. Hover fills with `wash`. Active moves down 1 px. Disabled has an opacity of 0.42.
- **Primary** (`.vw-btn--primary`): fill `fg`, text `bg`, weight 600. Hover changes the fill to `accent`. Use one for each view.
- **Outline** (`.vw-btn--outline`): hairline border on `wash`. Hover fills with `ice`.
- **Danger** (`.vw-btn--danger`): text `danger`, with a border and a faint fill mixed from `danger`.
- **Link** (`.vw-btn--link`): text `accent` at 13 px.
- **Icon** (`.vw-btn--icon`): at least 44 px by 44 px.

### Fields

- **Input** (`.vw-input`): border `edge`, fill `wash`, padding 12 px, radius 10 px, text 16 px.
- **Select** (`.vw-select`): fill `panel`, text 14 px.
- **Field** (`.vw-field`): a label at 13 px in `muted` above its control, with a gap of 6 px.
- **Switch** (`.vw-switch`): 44 px by 25 px. On, the track is `accent` and the knob is `bg`.
- **Segmented control** (`.vw-segmented`): the pressed option is a `panel` tile with `accent` text.

### Status

- **Chip** (`.vw-chip`): a pill with a hairline border and a 6 px dot. The variants `success`, `warning`, `danger` and `accent` change the text color only.
- **Badge** (`.vw-badge`): `accent` text on `ice`. Use it for one fact, not for a row of tags.
- **Live mark** (`.vw-live`): a dot that is `success`, `warning` when the data is stale, and `danger` offline.
- **Banner** (`.vw-banner`): one line with a `warning` icon, for a state that needs an action.

### Data

- **Table** (`.vw-table`): no outer border. Hairline between rows, head text at 13 px in `muted`, a selected row on `wash`.
- **Stat** (`.vw-stat`): a label and a value of 22 px in a grid with a hairline above and below. It is not a card.
- **Row table** (`.vw-table--rows`): the table of a list. See the Row Card Rule.
- **Metric cards** (`.vw-metrics` in `.vw-metric-group`): the facts above a table, and the numbers of the day on the Measurements screen. Each metric is a card with the `wash` surface, a hairline border and the `md` radius. It has a label, a value of 20 px and a short note. A date shows its age as the value and the exact time as the note. Help text shows on request, with the pointer, the focus or a touch (`.vw-tip`). A wide window shows the cards in one row of equal columns. A phone shows an even count of cards in two columns. It shows an odd count in one column of compact cards of about 56 px, with the label left and the value right. Each card of a group has the same width and the same height at each width of the window. A metric can have a short label for a phone. The help text of a phone shows below the complete group, so it covers no help button. A card has no shadow, no gradient, no icon and no accent color. A caption (`.vw-metric-caption`) below the cards says what they count.
- **Paging control** (`.vw-paging`): "Previous", "Next" and the row count of a page (50 or 100). A direction without a page shows as a blocked button. On a phone the row count has its own line, so the two buttons stay on one line. After a step, the screen heading has the focus.
- **State** (`.vw-state`) and **empty line** (`.vw-empty`): the loading, empty and error forms of a screen.

### Layers

- **Dialog** (`.vw-dialog`): 490 px wide, or 760 px with `--wide`, at most 94 percent of the window. The `--detail` form is 980 px wide, with a head that stays and a body that scrolls, and it fills the screen of a phone.
- **Toast** (`.vw-toast`): fill `fg`, text `bg`, at the bottom center, above the safe area.

### Navigation

- **Sidebar item** (`.vw-nav-item`): the current page has a `wash` fill and a hairline border, set by `aria-current="page"`.
- **Drawer**: at 1050 px and below, the sidebar opens over a shaded page.

### Signature: the path as an identity

A note path names one note. Two different paths must never show the same text.

The console shows each hidden or direction character of a path as a visible code, for example `⟨U+202E⟩`. It shows each space that a page does not show as `⟨U+0020⟩`. A diff line shows an invisible character that a change added in the same way, and keeps an emoji sequence whole.

### Focus and motion

Each interactive class has a focus ring: 2 px solid `accent` with an offset of 2 px, on `:focus-visible`. The transition time is 0.15 s. With `prefers-reduced-motion: reduce`, each animation and each transition of the system stops.

### The three bundles

| Export | Host | Scope |
| --- | --- | --- |
| `CONSOLE_CSS` | The owner console | The theme is `data-vw-theme` on the root element |
| `PAGES_CSS` | Consent, home, note bridge and message pages | The same attribute. These pages run no script |
| `renderPluginCss()` | The Obsidian plugin | Each rule is under `.vaultwire-ui`, and no rule names a bare element |

The plugin keeps the native Obsidian settings rows. The scope keeps the system out of Obsidian and of other plugins.

<!-- ste-disable-next-line style/contraction -->
## Do's and Don'ts

### Do:

- **Do** read each color through a `--vw-` token.
- **Do** give each control a target of 44 px on a touch device and a visible focus ring.
- **Do** use `.vw-table--rows` for a list whose rows open a detail, and `.vw-table--stack` with `data-label` cells for another table on a phone.
- **Do** open the detail of a list row in the detail window at each width.
- **Do** select the icon of a client with `clientIcon`, so a client has one icon on each surface.
- **Do** name the target in the confirmation of a destructive action, and use `.vw-btn--danger` for it.
- **Do** make Deny the default action of a consent page, and leave the delete permission clear at the start.
- **Do** show a path with each hidden character and each lost space as a visible code.
- **Do** write each interface text in the catalog of its surface, in English and in Spanish.
- **Do** keep the solid background of a blurred surface and the reduced-motion rule.
- **Do** show only data that the server has.

<!-- ste-disable-next-line style/contraction -->
### Don't:

- **Do not** put a color literal in a component style.
- **Do not** use `overflow-wrap: anywhere` on a table cell.
- **Do not** hide a table column on a phone to make the table fit.
- **Do not** build a grid of identical cards as a page structure, put a tag-style label above a heading, or line up many badges.
- **Do not** use a blurred color glow, a color halo or a gradient page background.
- **Do not** put a colored divider on one side of a row or a card.
- **Do not** lower the opacity of text to show a state. Use a state color.
- **Do not** name a bare element in a rule of the plugin bundle.
- **Do not** show an invented metric, percentage or history.
