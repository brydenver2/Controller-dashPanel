#!/usr/bin/env node
/*
 * build:css — compile the dashboard/navigation SCSS and guard against drift.
 *
 * Why this exists
 * ---------------
 * themes/dashboard.scss @imports themes/navigation.scss, but the compiled
 * themes/dashboard.css is committed to the repo. Nothing in the old build
 * (`npm run build` == `tsc` only) ever recompiled it, so the committed CSS
 * silently drifted away from its SCSS source. That is how the tabbed
 * navigation shipped with no stylesheet in the first place, and how
 * themes/controller.scss's .picLockIcon / virtualEquipment rules went
 * missing from themes/dashboard.css.
 *
 * Usage
 * -----
 *   node scripts/build/buildCss.js            compile scss -> css in place
 *   node scripts/build/buildCss.js --check    compile to a temp dir and
 *                                             fail (exit 1) if a committed
 *                                             .css differs from its source.
 *
 * --check is what CI / `npm test` uses: it never writes, so a stale committed
 * stylesheet is a test failure rather than a silent runtime surprise.
 *
 * Scope — why only these two
 * ---------------------------
 * Several other committed stylesheets in this repo are AHEAD of their .scss
 * source: themes/controller.css, themes/messageManager.css, themes/vlist.css,
 * themes/default.css and themes/configPage.css contain rules that were
 * hand-edited into the CSS and never back-ported to the SCSS (for example
 * div.picVacationMode, the messageManager send-queue layout, and the vlist
 * scrollbar reservation). Recompiling those would DELETE those rules and
 * regress the UI.
 *
 * dashboard.css is special: it is the only committed stylesheet that is
 * genuinely BEHIND its source (it is missing .picLockIcon, .picAdminLocked
 * and the virtualEquipment rules that live in controller.scss). Those are
 * additive rules, so recompiling it restores them rather than regressing
 * anything.
 *
 * So the guard covers exactly the stylesheets this build owns:
 *   dashboard.scss   -> dashboard.css    (includes default + controller + navigation)
 *   navigation.scss  -> navigation.css
 *
 * To bring another stylesheet under the guard, first back-port its CSS-only
 * edits into the matching .scss, then add it to ENTRIES below.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const THEMES_DIR = path.join(REPO_ROOT, 'themes');

// SCSS entry points that produce a committed CSS artefact of the same name.
const ENTRIES = ['dashboard.scss', 'navigation.scss'];

function sassBinary() {
  const local = path.join(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'sass.cmd' : 'sass'
  );
  if (fs.existsSync(local)) return local;
  return null; // fall back to npx
}

function compileOne(scssName, outFile) {
  const src = path.join(THEMES_DIR, scssName);
  const bin = sassBinary();

  if (!bin) {
    process.stderr.write(
      'Dart Sass is not installed locally.\n' +
        'Run `npm install` (sass is a devDependency) and try again.\n'
    );
    process.exit(1);
  }

  try {
    // Source maps are emitted alongside the CSS to match the repo's existing
    // convention (themes/*.css.map are committed for every stylesheet), but
    // the CSS itself does not reference them -- the committed stylesheets
    // carry no sourceMappingURL comment, and the build keeps it that way.
    execFileSync(
      bin,
      ['--style=expanded', '--source-map', '--source-map-urls=relative', src, outFile],
      {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      }
    );
    // Strip the sourceMappingURL comment the compiler adds -- the other
    // committed stylesheets in this repo do not carry one.
    const css = fs.readFileSync(outFile, 'utf8');
    const stripped = css.replace(/\n?\/\*# sourceMappingURL=[^*]*\*\/\s*$/, '\n');
    if (stripped !== css) {
      fs.writeFileSync(outFile, stripped);
    }
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr) : String(err.message);
    process.stderr.write(`sass failed for ${scssName}:\n${stderr}\n`);
    process.exit(1);
  }
}

function normalise(text) {
  // Sass emits a trailing newline; some editors strip it. Compare on
  // normalised content so a pure EOF-newline difference is not a failure.
  return text.replace(/\r\n/g, '\n').replace(/\n+$/, '\n');
}

/**
 * Normalise a source map for comparison.
 *
 * The `sources` array holds paths RELATIVE TO THE OUTPUT DIRECTORY, so a map
 * compiled into a temp directory records a different (longer) path than the
 * same map compiled into themes/. The mappings -- the part that actually
 * describes the CSS -- are identical. Compare the sources by basename so a
 * map compiled anywhere is judged against the committed one.
 */
function normaliseMap(text) {
  try {
    const map = JSON.parse(text);
    if (Array.isArray(map.sources)) {
      map.sources = map.sources.map((s) => path.basename(s));
    }
    return JSON.stringify(map);
  } catch {
    // Not valid JSON -- compare the raw text.
    return normalise(text);
  }
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const outDir = checkOnly
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'dashpanel-css-'))
    : THEMES_DIR;

  const stale = [];

  for (const scssName of ENTRIES) {
    const cssName = scssName.replace(/\.scss$/, '.css');
    const outFile = path.join(outDir, cssName);
    compileOne(scssName, outFile);

    if (!fs.existsSync(outFile)) {
      process.stderr.write(`ERROR: sass produced no output for ${scssName}\n`);
      process.exit(1);
    }

    if (checkOnly) {
      const committedPath = path.join(THEMES_DIR, cssName);
      if (!fs.existsSync(committedPath)) {
        stale.push(`${cssName}: missing from the repo (scss source exists)`);
        continue;
      }
      const committed = normalise(fs.readFileSync(committedPath, 'utf8'));
      const compiled = normalise(fs.readFileSync(outFile, 'utf8'));
      if (committed !== compiled) {
        stale.push(`${cssName}: committed CSS differs from ${scssName}`);
      }

      // The repo commits a .css.map alongside every stylesheet, so a stale
      // map is the same class of drift as a stale stylesheet -- it would
      // point a developer at the wrong source. Guard it too.
      const mapName = `${cssName}.map`;
      const outMap = path.join(outDir, mapName);
      const committedMap = path.join(THEMES_DIR, mapName);
      if (fs.existsSync(outMap) && fs.existsSync(committedMap)) {
        const committedMapText = normaliseMap(fs.readFileSync(committedMap, 'utf8'));
        const compiledMapText = normaliseMap(fs.readFileSync(outMap, 'utf8'));
        if (committedMapText !== compiledMapText) {
          stale.push(`${mapName}: committed source map differs from ${scssName}`);
        }
      }
    } else {
      process.stdout.write(`compiled themes/${scssName} -> themes/${cssName}\n`);
    }
  }

  if (checkOnly) {
    if (stale.length) {
      process.stderr.write(
        'SCSS/CSS drift detected:\n' +
          stale.map((s) => `  - ${s}\n`).join('') +
          '\nRun `npm run build:css` and commit the regenerated stylesheets.\n'
      );
      process.exit(1);
    }
    process.stdout.write(
      `CSS drift check passed: ${ENTRIES.length} stylesheets match their SCSS source.\n`
    );
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

main();
