/**
 * Full Static API Contract Checker
 * Scans ALL frontend src for api.get/post/put/patch/delete(...) calls
 * and verifies each one against ALL mounted backend routes in src/routes/index.js + index.js.
 */
const fs = require('fs');
const path = require('path');

const FRONTEND_SRC = path.resolve(__dirname, '../../Hero-Frontend-frontend/src');
const BACKEND_ROOT = path.resolve(__dirname, '..');
const ROUTES_DIR = path.join(BACKEND_ROOT, 'src', 'routes');
const ROUTES_INDEX = path.join(ROUTES_DIR, 'index.js');
const SERVER_INDEX = path.join(BACKEND_ROOT, 'index.js');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function normalizeRoutePath(p) {
  let clean = (p || '').replace(/\/+/g, '/');
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  if (!clean.startsWith('/')) clean = '/' + clean;
  return clean;
}

function parseRouteFile(filePath, mountPrefix, outRoutes) {
  if (!fs.existsSync(filePath)) return;
  const src = fs.readFileSync(filePath, 'utf8');

  // Direct router.get/post/put/patch/delete('/subpath', ...)
  const directRe = /router\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]*)\2/g;
  let m;
  while ((m = directRe.exec(src)) !== null) {
    const method = m[1].toUpperCase();
    const sub = m[3] === '/' ? '' : m[3];
    const fullPath = normalizeRoutePath(mountPrefix + sub);
    const pattern = new RegExp('^' + fullPath.replace(/:[^/]+/g, '[^/]+') + '$');
    outRoutes.push({ method, fullPath, pattern });
  }

  // Chained router.route('/subpath').get(...).post(...)...
  const routeChainRe = /router\.route\(\s*(['"`])([^'"`]*)\1\s*\)([\s\S]*?);/g;
  while ((m = routeChainRe.exec(src)) !== null) {
    const sub = m[2] === '/' ? '' : m[2];
    const fullPath = normalizeRoutePath(mountPrefix + sub);
    const pattern = new RegExp('^' + fullPath.replace(/:[^/]+/g, '[^/]+') + '$');
    const chain = m[3];
    const methodRe = /\.(get|post|put|patch|delete)\(/g;
    let mm;
    while ((mm = methodRe.exec(chain)) !== null) {
      outRoutes.push({ method: mm[1].toUpperCase(), fullPath, pattern });
    }
  }
}

// 1. Collect all mounted routes from src/routes/index.js
const indexSrc = fs.readFileSync(ROUTES_INDEX, 'utf8');
const varToFile = new Map();
const reqVarRe = /const\s+(\w+)\s*=\s*require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g;
let rm;
while ((rm = reqVarRe.exec(indexSrc)) !== null) {
  let target = rm[2];
  if (!target.endsWith('.js')) target += '.js';
  varToFile.set(rm[1], path.join(ROUTES_DIR, target));
}

const backendRoutes = [];

// router.use('/prefix', VarName) or router.use('/prefix', require('./File'))
const mountRe = /router\.use\(\s*(['"`])([^'"`]+)\1\s*,\s*(.+?)\)\s*;/g;
while ((rm = mountRe.exec(indexSrc)) !== null) {
  const prefix = rm[2];
  const arg = rm[3].trim();
  let targetFile = varToFile.get(arg);
  if (!targetFile) {
    const inlineReq = arg.match(/require\(\s*['"]\.\/([^'"]+)['"]\s*\)/);
    if (inlineReq) {
      let f = inlineReq[1];
      if (!f.endsWith('.js')) f += '.js';
      targetFile = path.join(ROUTES_DIR, f);
    }
  }
  if (targetFile) {
    parseRouteFile(targetFile, prefix, backendRoutes);
  } else if (arg.includes('express') === false && !arg.startsWith('(')) {
    // Also handle direct routes on index router if any
  }
}

// Also check direct router.get/post in src/routes/index.js and app.get/post in index.js
parseRouteFile(ROUTES_INDEX, '', backendRoutes);
if (fs.existsSync(SERVER_INDEX)) {
  const srvSrc = fs.readFileSync(SERVER_INDEX, 'utf8');
  const appDirectRe = /app\.(get|post|put|patch|delete)\(\s*(['"`])\/api\/v1([^'"`]*)\2/g;
  while ((rm = appDirectRe.exec(srvSrc)) !== null) {
    const fullPath = normalizeRoutePath(rm[3]);
    const pattern = new RegExp('^' + fullPath.replace(/:[^/]+/g, '[^/]+') + '$');
    backendRoutes.push({ method: rm[1].toUpperCase(), fullPath, pattern });
  }
}

// 2. Scan ALL frontend calls to api.get/post/put/patch/delete(...)
const files = walk(FRONTEND_SRC);
// Matches api.method( <arg1> [, ...] ) where <arg1> can be a template literal, string literal, or string concatenation
const callRe = /\bapi\.(get|post|put|patch|delete)\(\s*(`[^`]*`|'[^']*'|"[^"]*")(?:\s*\+\s*([^,)]+))?/g;
const mismatches = [];
let totalChecked = 0;

for (const file of files) {
  const content = fs.readFileSync(file, 'utf8');
  let cm;
  while ((cm = callRe.exec(content)) !== null) {
    const method = cm[1].toUpperCase();
    let rawLiteral = cm[2];
    const concatTail = cm[3] || '';

    // Strip surrounding quotes/backticks
    let urlExpr = rawLiteral.slice(1, -1);

    // Ignore external URLs
    if (/^https?:\/\//i.test(urlExpr)) continue;

    // Replace ${...} with PARAM
    urlExpr = urlExpr.replace(/\$\{[^}]+\}/g, 'PARAM');

    // Handle simple string concatenation e.g. '/loads/' + id + '/assign'
    if (concatTail) {
      // Remove query-string tail if concatenated
      const parts = concatTail.split('+').map(p => p.trim());
      for (const part of parts) {
        if ((part.startsWith("'") && part.endsWith("'")) || (part.startsWith('"') && part.endsWith('"'))) {
          const lit = part.slice(1, -1);
          if (lit.startsWith('?')) break;
          urlExpr += lit;
        } else if (part.startsWith('`') && part.endsWith('`')) {
          urlExpr += part.slice(1, -1).replace(/\$\{[^}]+\}/g, 'PARAM');
        } else {
          urlExpr += 'PARAM';
        }
      }
    }

    // Strip query string and normalize
    const cleanUrl = normalizeRoutePath(urlExpr.split('?')[0]);
    if (!cleanUrl || cleanUrl === '/') continue;

    totalChecked++;
    const matched = backendRoutes.some(r => r.method === method && r.pattern.test(cleanUrl));
    if (!matched) {
      mismatches.push({
        file: path.relative(FRONTEND_SRC, file),
        method,
        url: cleanUrl
      });
    }
  }
}

console.log(`Checked ${totalChecked} frontend API calls against ${backendRoutes.length} mounted backend routes.`);
if (mismatches.length === 0) {
  console.log('0 mismatches found!');
  process.exit(0);
} else {
  console.log(`Found ${mismatches.length} mismatch(es):`);
  mismatches.forEach(mm => console.log(`  [${mm.method}] ${mm.url} (${mm.file})`));
  process.exit(1);
}
