/**
 * Tests for the tabbed navigation stylesheet + palette contract.
 *
 * Per kanban t_a91fc375, two things were true before this landed and both
 * silently broke the UI:
 *
 *   1. themes/dashboard.scss @imports themes/navigation.scss, but the
 *      committed themes/dashboard.css had never been recompiled. The
 *      navigation therefore shipped as JavaScript with no stylesheet.
 *
 *   2. themes/navigation.scss hardcoded a purple gradient
 *      (#667eea -> #764ba2) that shares NO colour with the AquaButler
 *      Layer 3 theme (navy #0050b3 on #f5f8fc). Merging it as-is injected a
 *      purple nav bar into the navy theme.
 *
 * The fix was to define the nav colours as CSS custom properties
 * (--aqb-nav-*) in each theme and have navigation.scss consume them, plus a
 * build step (`npm run build:css` / `npm run check:css`) that compiles the
 * SCSS and fails when the committed CSS drifts from its source.
 *
 * These tests lock in the contract so neither can regress silently.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Locate the repo root from wherever this file was compiled to.
 *
 * The suite runs from dist/server/aquabutler/__tests__/, so a fixed number of
 * ".." hops is fragile. Walk up until the themes/ directory appears.
 */
function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, "themes", "dashboard.css"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`could not locate the repo root from ${start}`);
}

const REPO_ROOT = findRepoRoot(__dirname);
const THEMES = path.join(REPO_ROOT, "themes");

function read(relative: string): string {
  return fs.readFileSync(path.join(THEMES, relative), "utf8");
}

/* ---------- the compiled stylesheet must carry the nav ---------- */

test("compiled dashboard.css contains the navigation selectors", () => {
  const css = read("dashboard.css");
  // A tabbed nav that renders unstyled is the exact failure this guards.
  assert.match(css, /\.picMainNav\s*\{/, "dashboard.css is missing .picMainNav");
  assert.match(css, /\.picNavTab\s*\{/, "dashboard.css is missing .picNavTab");
});

test("compiled navigation.css contains the navigation selectors", () => {
  const css = read("navigation.css");
  assert.match(css, /\.picMainNav\s*\{/, "navigation.css is missing .picMainNav");
  assert.match(css, /\.picNavTab\s*\{/, "navigation.css is missing .picNavTab");
});

test("the compiled nav rules are not inert (no malformed declarations)", () => {
  // PR #1 shipped the nav into dashboard.css with the typo
  // `background rgba(...)` (missing colon), so every nav rule parsed as an
  // invalid declaration and was silently dropped by the browser.
  const css = read("dashboard.css");
  const malformed = css.match(/^\s*(background|color)\s+rgba\(/gm);
  assert.equal(
    malformed,
    null,
    `dashboard.css has malformed declarations that the browser will drop: ${malformed}`
  );
});

/* ---------- the palette contract ---------- */

test("no purple from PR #1 survives in the navigation stylesheet", () => {
  const scss = read("navigation.scss");
  assert.doesNotMatch(scss, /#667eea/i, "navigation.scss still hardcodes #667eea");
  assert.doesNotMatch(scss, /#764ba2/i, "navigation.scss still hardcodes #764ba2");
});

test("no purple from PR #1 survives in the compiled navigation stylesheet", () => {
  const css = read("navigation.css");
  assert.doesNotMatch(css, /#667eea/i, "navigation.css still hardcodes #667eea");
  assert.doesNotMatch(css, /#764ba2/i, "navigation.css still hardcodes #764ba2");
});

test("navigation.scss sources its colours from custom properties", () => {
  const scss = read("navigation.scss");
  // Every colour in the nav must resolve through a --aqb-nav-* property so
  // the nav follows whichever theme is active.
  const hexLiterals = scss.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const hex of hexLiterals) {
    // The only permitted literals are the documented fallback values, which
    // are the AquaButler palette and appear inside var(--aqb-*, #fallback).
    assert.match(
      hex,
      /^#(0050b3|ffffff|7db4e6)$/i,
      `navigation.scss has an unthemed colour literal: ${hex}`
    );
  }
  assert.match(scss, /var\(--aqb-nav-bg/, "navigation.scss does not use --aqb-nav-bg");
  assert.match(scss, /var\(--aqb-nav-fg/, "navigation.scss does not use --aqb-nav-fg");
  assert.match(
    scss,
    /var\(--aqb-nav-accent/,
    "navigation.scss does not use --aqb-nav-accent"
  );
});

/* ---------- every theme that can be active must define the properties ---------- */

test("every theme defines the --aqb-nav-* custom properties", () => {
  const required = [
    "--aqb-nav-bg",
    "--aqb-nav-fg",
    "--aqb-nav-fg-active",
    "--aqb-nav-accent",
    "--aqb-nav-surface",
    "--aqb-nav-surface-hi",
    "--aqb-nav-active-bg",
    "--aqb-nav-title-bg",
  ];

  const themes = ["aquabutler/theme.css", "aqualinkd/theme.css", "aqualinkd-dark/theme.css"];
  for (const theme of themes) {
    const css = read(theme);
    for (const prop of required) {
      assert.ok(
        css.includes(`${prop}:`),
        `${theme} does not define ${prop}; the nav would fall back to the default palette`
      );
    }
  }
});

test("the AquaButler nav palette is the navy Layer 3 theme palette", () => {
  const css = read("aquabutler/theme.css");
  assert.match(css, /--aqb-nav-bg:\s*#0050b3\b/i, "AquaButler nav background must be #0050b3");
  // The nav background must match the theme's own header colour, otherwise
  // the nav bar and the header above it are two different navies.
  const header = css.match(/--head_background:\s*([#\w]+)/i);
  assert.ok(header, "aquabutler/theme.css does not define --head_background");
  assert.equal(
    header![1].toLowerCase(),
    "#0050b3",
    "--aqb-nav-bg and --head_background must be the same colour"
  );
});

/* ---------- the tabbed-nav wiring in pages/index.html ---------- */

test("pages/index.html wires the tab groups and the panel init", () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, "pages", "index.html"), "utf8");

  // No merge conflict markers.
  assert.doesNotMatch(html, /^<<<<<<< /m, "index.html still has conflict markers");
  assert.doesNotMatch(html, /^>>>>>>> /m, "index.html still has conflict markers");

  // Layer 3 panel init must survive the PR #1 union resolution.
  assert.match(html, /\$\('div\.picValves'\)\.valves\(\)/, "picValves init is missing");
  assert.match(html, /\$\('div\.picCovers'\)\.covers\(\)/, "picCovers init is missing");
  assert.match(html, /class="picValves/, "the picValves panel is missing");
  assert.match(html, /class="picCovers/, "the picCovers panel is missing");

  // PR #1 tabbed nav must survive.
  const tabGroups = html.match(/data-tab-group=/g) || [];
  assert.ok(
    tabGroups.length >= 10,
    `expected data-tab-group on every control panel, found ${tabGroups.length}`
  );
  assert.match(html, /\.picNavTab/, "the nav tab handler is missing");
});
