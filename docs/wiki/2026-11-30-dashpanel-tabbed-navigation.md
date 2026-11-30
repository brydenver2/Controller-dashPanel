# 2026-11-30 — dashPanel tabbed navigation (PR #1) + SCSS build guard + AquaButler navy nav

> **The remaining piece of the dashPanel fork modernization.** Layer 1 (multi-tenant MQTT shell), Layer 2 (five widgets + audit log) and Layer 3 (AquaButler theming) are merged. PR #1 ("Add tabbed navigation and responsive mobile layout") was the last unlanded piece — and it could not land as-written.
>
> **Author:** Friday (kanban `t_a91fc375`)
> **Branch:** `feat/aquabutler-tabbed-nav-t_a91fc375` (base `8399898`, PR #1 merge `5574103`)
> **Status:** Code + tests + wiki in one commit. PR opened against `brydenver2/Controller-dashPanel:master`.

---

## Overview

PR #1 (`brydenver2:copilot/modernize-web-interface-layout`) added a tabbed nav bar to
`pages/index.html` and a `themes/navigation.scss`. It could not be merged directly —
`mergeable_state: dirty` since 2025-11-15 — and two problems had to be solved before
landing it:

1. **The conflict was complementary, not competing.** Master had added the
   `picValves` / `picCovers` panels and their jQuery init; PR #1 had added
   `data-tab-group` attributes and a ~90-line tab-switching script. Both sides were
   needed. The union resolution (0 conflict markers) was produced by Shuri and
   preserved as commit `5574103` on `fix/pr1-union-resolution-resolved`.

2. **The nav would have shipped unstyled and off-brand.** This was *not* in the
   original audit — see [Architecture](#architecture) for the three separate defects
   that were found and fixed.

### What actually shipped

| Item | Before | After |
|---|---|---|
| Nav stylesheet | `themes/dashboard.css` had **0** nav selectors — the nav rendered unstyled | Recompiled from SCSS; `.picMainNav` / `.picNavTab` present in `themes/dashboard.css` |
| Nav palette | Hardcoded purple gradient `#667eea → #764ba2` | AquaButler navy `#0050b3` via `--aqb-nav-*` custom properties, defined per theme |
| SCSS toolchain | **None.** `npm run build` was `tsc` only; `node_modules/.bin/` had no `sass` | `sass` devDependency + `npm run build:css` / `npm run check:css` |
| Drift guard | None — CSS silently drifted from its SCSS | `npm run check:css` fails when a committed `.css` differs from its source; wired into `npm test` |
| Tab switching | **Broken.** Tabs changed the `active` class but every panel stayed visible | Panels show/hide correctly for all 7 tabs |
| Tests | 75 | 84 (75 existing + 9 new regression tests) |

## Architecture

### The stylesheet build

`themes/dashboard.scss` imports three sources:

```scss
@import "default.scss";
@import "controller.scss";
@import "navigation.scss";
```

and `themes/dashboard.css` is the **committed** compilation of that file, linked at
`pages/index.html:65`. The link existed; the compilation did not. PR #1 shipped
`themes/navigation.scss` but never recompiled, so `themes/dashboard.css` carried no
navigation rules at all — the tabbed nav would have rendered as unstyled `<button>`
elements.

**The build tool is `scripts/build/buildCss.js`** (Node, no shell dependency):

```bash
npm run build:css     # compile dashboard.scss + navigation.scss -> .css in place
npm run check:css     # compile to a temp dir, fail (exit 1) if a committed .css is stale
```

`check:css` is wired into `npm test`, so a stale committed stylesheet is a **test
failure** rather than a silent runtime surprise:

```
> npm run check:css
SCSS/CSS drift detected:
  - navigation.css: committed CSS differs from navigation.scss

Run `npm run build:css` and commit the regenerated stylesheets.
```

### Why the build covers exactly two stylesheets

Most committed stylesheets in this repo are **ahead** of their `.scss` source,
because the CSS was hand-edited and never back-ported to the SCSS. Recompiling them
deletes those rules and regresses the UI. Measured before the fix:

| Stylesheet | committed `.css` | its `.scss` | verdict |
|---|---|---|---|
| `messageManager.css` | 35664 B | 14278 B | hand-edited — **must not** recompile |
| `configPage.css` | 3643 B | 2744 B | hand-edited — **must not** recompile |
| `aqualinkd/theme.css` | 11812 B | 215 B | hand-edited — **must not** recompile |
| `dashboard.css` | 11744 B | — | genuinely **behind** — safe to recompile |

`dashboard.css` was behind its source in a way that mattered: it was missing the
`.picLockIcon`, `.picAdminLocked` and `virtualEquipment` rules that live in
`controller.scss`. Those are additive, so recompiling **restored** them (master: 0
occurrences; after: 2 / 1 / 11) rather than regressing anything.

`scripts/build-scss.sh` previously compiled **every** `themes/*.scss` and every
`themes/*/theme.scss` — a landmine that would have wiped hand-edited CSS across ten
themes. It now delegates to `buildCss.js` so the npm scripts and the shell wrapper
cannot drift apart.

### The nav palette contract

`themes/navigation.scss` consumes CSS custom properties instead of hardcoded hex
values. Every theme that can be active defines them:

| Property | Purpose |
|---|---|
| `--aqb-nav-bg` | nav bar background (the theme's header colour) |
| `--aqb-nav-fg` | default tab label colour |
| `--aqb-nav-fg-active` | label colour of the selected tab |
| `--aqb-nav-accent` | focus ring / active underline |
| `--aqb-nav-surface` | inactive tab surface |
| `--aqb-nav-surface-hi` | hovered inactive tab surface |
| `--aqb-nav-active-bg` | selected tab background |
| `--aqb-nav-title-bg` | control-panel title strip background |

Defined in `themes/aquabutler/theme.css` (navy `#0050b3` — identical to the theme's
own `--head_background`, so the nav bar and the header above it are one navy),
`themes/aqualinkd/theme.css` (`rgb(43,106,143)`) and
`themes/aqualinkd-dark/theme.css` (`rgb(32,56,78)`). The fallback values in
`navigation.scss` are the AquaButler palette.

The AquaButler theme is the only one the dashboard actually loads (Layer 3 removed
the theme toggle and forces `theme = 'aquabutler'`), but the other two define the
properties so the nav follows whichever theme is active if the toggle ever returns.

### The tab-switching fix

**This is the defect that mattered most, and it was not in the original audit.**

`themes/widgets.css` drives panel visibility through custom properties:

```css
div.picPumps {
    order: var(--picPumps-order);
    display: var(--picPumps-display) !important;
}
```

That `!important` is the drag-and-drop layout editor's mechanism — it persists each
panel's visibility to localStorage so a user can hide a panel and have it stay
hidden across reloads.

PR #1's tab script used jQuery `.show()` / `.hide()`, which writes an **inline**
`display: none`. An inline style loses to a stylesheet `!important`, so the panel
stayed visible. The symptom was that clicking a tab changed the highlighted tab and
hid exactly one panel (`picController`, the only one without a `!important` rule),
while every other panel stayed on screen.

**The fix drives the same custom properties the widgets already use**, so there is
one source of truth for panel visibility and no `!important` fight:

```js
$(':root').css('--' + widgetClass + '-display', visible ? layoutDisplay : 'none');
```

Two details that matter:

- The widget class is matched against an explicit list
  (`picBodies`, `picCircuits`, `picLights`, `picPumps`, `picChemistry`,
  `picSchedules`, `picFilters`, `picValves`, `picCovers`, `picVirtualCircuits`),
  not a loose `pic*` prefix — panels also carry helper classes
  (`picControlPanel`, `picPumpContainer`, `picScheduleContainer`) that are not
  widget ids.
- `scripts/dashboard.js` restores each `--picX-display` from localStorage *after*
  the widgets finish their AJAX init, which would clobber the tab state. The tab
  state is therefore re-applied on a bounded retry until the layout settles
  (`settleTab()`, 40 × 50 ms). This replaces the 100 ms `setInterval` that PR #1
  used — that loop was a symptom of the `!important` fight, not a fix for it.

## Operation

The nav bar renders in the dashboard header, above the widget panels. Seven tabs:
**Overview, Bodies, Circuits, Pumps, Chemistry, Schedules, Config**.

- **Overview** shows the controller panel plus Bodies, Circuits, Lights, Pumps,
  Chemistry and Schedules — the panels that carry `data-tab-group="overview,…"`.
- **Bodies / Circuits / Pumps / Chemistry / Schedules** show only that group.
- **Config** swaps the dashboard for the configuration page.

The active tab is persisted in `localStorage.activeTab` and restored on the next load.

**To preview the dashboard without a live pool controller**, use the static preview
server — it mirrors the production routing (`pages/` mounted at `/`, assets at their
absolute prefixes) so the page resolves the same asset URLs:

```bash
node scripts/build/previewServer.js 8099
# -> http://127.0.0.1:8099/
```

The widget panels will render empty because the preview server is static and the
widgets fetch their data from the backend API (the resulting `HTTP 404: Not Found`
is a preview-harness artifact, **not** a product defect). The navigation, the theme
and the tab switching are all fully exercised by the preview.

### Verified behaviour

Measured in a real browser against the preview server with the AquaButler theme
active:

```
navBg:       rgb(0, 80, 179)      <- #0050b3 navy, no gradient
navImg:      none
headerBg:    rgb(0, 80, 179)      <- nav and header are one navy
bodyBg:      rgb(245, 248, 252)   <- #f5f8fc light
tabCount:    7
activeTabs:  ["overview"]          <- exactly one active tab
```

Panel visibility per tab, read from `getComputedStyle`:

| Tab | Visible panels |
|---|---|
| overview | picController, picBodies, picCircuits, picLights, picPumps, picChemistry, picSchedules |
| bodies | picBodies, picFilters, picValves, picCovers |
| circuits | picCircuits, picLights, picVirtualCircuits |
| pumps | picPumps |
| chemistry | picChemistry |
| schedules | picSchedules |

Responsive layout at ≤600px: the nav switches to `space-around`, tab labels are
hidden (`display: none` on `.picNavTabText`) leaving an icon-only row, tab font
drops to 11.9px. No horizontal overflow.

## Configuration

**Zero new configuration.** The nav palette is theme-driven; the AquaButler theme
is unconditional (Layer 3 removed the theme toggle).

One build-time dependency is new: `sass` is now a `devDependency`. A fresh clone
needs `npm install` before `npm run build:css` / `npm run check:css` will work —
`buildCss.js` fails with an explicit message rather than silently reaching for the
network.

## Troubleshooting

**The nav renders unstyled (plain buttons, no navy bar).**
The committed CSS has drifted from its SCSS. Run `npm run build:css` and commit the
result. `npm run check:css` detects this — it is wired into `npm test`.

**The nav is purple.**
A stale `themes/dashboard.css` or `themes/navigation.css` from before the retheme
is being served. Recompile with `npm run build:css` and hard-reload the browser.
There should be **zero** occurrences of `#667eea` / `#764ba2` in `themes/`.

**Clicking a tab changes the highlight but the panels do not change.**
The tab script is setting inline `display` instead of driving the
`--picX-display` custom properties, so `themes/widgets.css`'s `!important` wins.
Check that `showTabPanels()` in `pages/index.html` contains
`$(':root').css('--' + widgetClass + '-display', …)`.

**A panel that the user hid in the layout editor reappears when switching tabs.**
Expected and intentional — the tab state is authoritative for the tabbed view. The
user's per-panel layout preference is restored when that panel's tab is shown.

**`npm run build:css` fails with "Dart Sass is not installed locally".**
Run `npm install`. `sass` is a devDependency; it is not installed globally.

**The nav bar and the header above it are two different navies.**
`--aqb-nav-bg` and `--head_background` have diverged in
`themes/aquabutler/theme.css`. They must both be `#0050b3`.
`server/aquabutler/__tests__/navigationTheme.test.ts` asserts this.

**A panel never disappears, even with the custom-property fix.**
The panel's `data-tab-group` attribute is missing or does not include the tab being
shown. Every control-panel div in `pages/index.html` needs one.

## Dependencies

- **PR #1** (`brydenver2:copilot/modernize-web-interface-layout`) — the source of
  the tabbed nav, `themes/navigation.scss`, and the responsive mobile layout. This
  branch is its union resolution with the Layer 3 master changes.
- **Layer 3 theming** (merged `8399898`) — the AquaButler theme the nav is
  rethemed to match. `themes/aquabutler/theme.css` is the palette source.
- **Layer 2 widgets** (merged `004cb65`) — the `picValves` / `picCovers` panels and
  the `themes/widgets.css` `!important` visibility mechanism the tab fix
  integrates with.
- **`themes/widgets.css`** — the drag-and-drop layout editor that owns the
  `--picX-display` custom properties. The tab system is now a second writer to the
  same properties by design; changes to that mechanism must keep the tab script in
  sync.
- **Dart Sass** — new devDependency, pinned `^1.108.2`.
- **`t_07cdb100`** — the parent audit that produced the union resolution.

## See Also

- `docs/wiki/2026-10-19-dashpanel-aquabutler-layer3.md` — Layer 3 (theming); the
  palette this nav now follows.
- `docs/wiki/2026-10-18-dashpanel-aquabutler-layer2.md` — Layer 2 (widgets); the
  `picValves` / `picCovers` panels this branch preserves.
- `themes/navigation.scss` — the nav styles, themed via custom properties.
- `themes/dashboard.scss` — imports `navigation.scss`; compiles to the committed
  `themes/dashboard.css`.
- `scripts/build/buildCss.js` — the SCSS build + drift guard.
- `scripts/build/previewServer.js` — static preview server for the visual check.
- `server/aquabutler/__tests__/navigationTheme.test.ts` — the 9 regression tests.
- `pages/index.html` — nav markup, `data-tab-group` attributes, and
  `showTabPanels()`.
- `themes/widgets.css` — the `--picX-display` mechanism the tab fix drives.

## Kanban trail

- `t_a91fc375` — this work.
- `t_07cdb100` — parent audit (8 findings; produced the union resolution).
- `t_ef7a57fc` — the 7 defect fixes (findings 1-5, 7-8) — separate card, not here.
- `t_69e98c63` — Bryan-directed setup-code UX work. Its uncommitted WIP was
  rescued by Shuri to `rescue/t_69e98c63-uncommitted-wip`; **not** applied here.
  It overlaps `server/aquabutler/api.ts` and
  `scripts/aquabutler/widgets/liveState.js`, neither of which this branch touches.
