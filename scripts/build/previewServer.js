#!/usr/bin/env node
/*
 * Static preview server for the dashPanel dashboard.
 *
 * Mirrors the production routing in server/Server.ts so the rendered page
 * resolves the same asset URLs (jquery, font-awesome, themes/, scripts/).
 * Used for the visual check of the tabbed navigation + AquaButler theme.
 *
 * Usage: node scripts/build/previewServer.js [port]
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PORT = Number(process.argv[2] || 8099);

// The dashboard page is served at the ROOT in production
// (express.static mounts pages/ at '/'), so its relative asset paths
// (themes/dashboard.css, jquery/dist/jquery.js, font-awesome/css/all.css)
// resolve against '/'. The preview server mirrors that: index.html is served
// at '/', and the asset trees are mounted at the matching absolute prefixes.
const MOUNTS = [
  ['/jquery-ui-touch-punch', path.join(REPO_ROOT, 'scripts', 'vendor')],
  ['/jquery-ui', path.join(REPO_ROOT, 'node_modules', 'jquery-ui', 'dist')],
  ['/jquery', path.join(REPO_ROOT, 'node_modules', 'jquery')],
  ['/font-awesome', path.join(REPO_ROOT, 'node_modules', '@fortawesome', 'fontawesome-free')],
  ['/themes', path.join(REPO_ROOT, 'themes')],
  ['/icons', path.join(REPO_ROOT, 'themes', 'icons')],
  ['/scripts', path.join(REPO_ROOT, 'scripts')],
  ['/socket.io-client', path.join(REPO_ROOT, 'node_modules', 'socket.io-client', 'dist')],
];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.map-min': 'application/json',
};

function resolveFile(pathname) {
  // Path traversal guard.
  const clean = decodeURIComponent(pathname).replace(/\.\.+/g, '');

  for (const [prefix, dir] of MOUNTS) {
    if (clean.startsWith(prefix)) {
      let rel = clean.slice(prefix.length);
      if (rel === '' || rel === '/') rel = '/index.html';
      const full = path.join(dir, rel);
      if (!full.startsWith(dir)) return null;
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      return null;
    }
  }

  // Everything else falls through to the pages/ directory, which production
  // serves at '/'.
  const pagesDir = path.join(REPO_ROOT, 'pages');
  const rel = clean === '' || clean === '/' ? '/index.html' : clean;
  const full = path.join(pagesDir, rel);
  if (full.startsWith(pagesDir) && fs.existsSync(full) && fs.statSync(full).isFile()) {
    return full;
  }
  return null;
}

const server = http.createServer((req, res) => {
  const pathname = url.parse(req.url).pathname;
  const file = resolveFile(pathname);

  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end(`404 ${pathname}`);
    return;
  }

  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`dashPanel preview server on http://127.0.0.1:${PORT}/pages/index.html\n`);
});
