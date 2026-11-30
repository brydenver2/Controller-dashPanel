#!/usr/bin/env bash
# scripts/build-scss.sh
#
# Compiles the SCSS sources that this repo builds into COMMITTED stylesheets,
# and (with --check) fails if a committed .css has drifted from its source.
#
# History
# --------
# This script used to compile EVERY themes/*.scss and every themes/*/theme.scss
# into its .css counterpart. That was destructive: most committed stylesheets
# in this repo are AHEAD of their .scss source because the CSS was hand-edited
# and never back-ported to the SCSS. Recompiling them DELETED those rules and
# regressed the UI.
#
# Concretely (sizes before the fix):
#   themes/messageManager.css  35664 bytes  vs  messageManager.scss  14278
#   themes/configPage.css       3643 bytes  vs  configPage.scss       2744
#   themes/aqualinkd/theme.css 11812 bytes  vs  theme.scss             215
#   ...and every other themes/*/theme.css, all of which carry hand edits.
#
# Only these two were genuinely BEHIND their source, and their missing rules
# are additive, so recompiling them restores rather than regresses:
#   themes/dashboard.scss   -> themes/dashboard.css   (default+controller+navigation)
#   themes/navigation.scss  -> themes/navigation.css
#
# dashboard.css was behind its source in a way that MATTERED: themes/navigation.scss
# was never compiled, so the tabbed navigation would have shipped its JavaScript
# with no stylesheet at all.
#
# The build itself lives in scripts/build/buildCss.js so that the npm scripts
# (`npm run build:css`, `npm run check:css`) and this wrapper cannot drift.
#
# Usage
# -----
#   bash scripts/build-scss.sh           compile the guarded stylesheets
#   bash scripts/build-scss.sh --check   fail if a committed .css is stale
#
# To bring another stylesheet under the guard, first back-port its CSS-only
# edits into the matching .scss, then add it to ENTRIES in buildCss.js.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

if [[ "${1:-}" == "--check" ]]; then
  exec node scripts/build/buildCss.js --check
fi

exec node scripts/build/buildCss.js
