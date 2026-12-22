/**
 * Role-based access guard for every API route.
 *
 * Mounted once in index.js in front of all API routers (app.use(['/api/v1', '/api'], rbacGuard)).
 * Rules live in src/config/rbacPolicy.js. See that file for how a decision is made.
 *
 * Design goals:
 *  - Never change public routes or how 401s are produced: if there is no valid token, the request
 *    simply continues and the router's own verifyToken / public handler decides.
 *  - Decide using the SAME route Express will run: routers are checked in mount order and routes
 *    in definition order, exactly like Express.
 */
const fs = require('fs');
const path = require('path');
const { sendError } = require('../utils/apiResponse');
const { HTTP_STATUS, ERROR_CODES } = require('../config/constants');
const { ROUTER_POLICY, ROUTE_EXCEPTIONS } = require('../config/rbacPolicy');
const { resolveAuthenticatedUser, extractToken } = require('./auth');

const ROUTES_DIR = path.join(__dirname, '..', 'routes');

// ---------- route table (mount order + route order, like Express) ----------
const toSegments = (p) => String(p || '').split('/').filter(Boolean);

function parseRouteFile(file) {
  const out = [];
  let src;
  try { src = fs.readFileSync(path.join(ROUTES_DIR, file + '.js'), 'utf8'); } catch (e) { return out; }
  const re = /router\.(get|post|put|patch|delete|all)\(\s*['"]([^'"]*)['"]|router\.route\(\s*['"]([^'"]*)['"]\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      out.push({ method: m[1].toUpperCase(), sub: m[2] });
    } else {
      const rest = src.slice(re.lastIndex);
      const end = rest.search(/router\.|module\.exports/);
      const chain = end === -1 ? rest : rest.slice(0, end);
      for (const mm of chain.matchAll(/\.(get|post|put|patch|delete|all)\(/g)) out.push({ method: mm[1].toUpperCase(), sub: m[3] });
    }
  }
  return out;
}

function buildMounts() {
  const mounts = [];
  // index.js mounts WarehouseInventoryRoutes at app level before the main API router
  mounts.push({ prefix: '/warehouse-inventory', file: 'WarehouseInventoryRoutes' });
  let idx = '';
  try { idx = fs.readFileSync(path.join(ROUTES_DIR, 'index.js'), 'utf8'); } catch (e) { /* ignore */ }
  const varToFile = {};
  for (const m of idx.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*require\(['"]\.\/([\w.]+)['"]\)/g)) varToFile[m[1]] = m[2].replace(/\.js$/, '');
  for (const m of idx.matchAll(/router\.use\(\s*['"]([^'"]+)['"]\s*,\s*(?:require\(['"]\.\/([\w.]+)['"]\)|(\w+))/g)) {
    const file = (m[2] || varToFile[m[3]] || '').replace(/\.js$/, '');
    if (file) mounts.push({ prefix: m[1], file });
  }
  const cache = {};
  for (const mt of mounts) {
    cache[mt.file] = cache[mt.file] || parseRouteFile(mt.file);
    mt.prefixSegs = toSegments(mt.prefix);
    mt.routes = cache[mt.file].map(r => ({ ...r, segs: toSegments(r.sub), full: (mt.prefix + (r.sub === '/' ? '' : r.sub)).replace(/\/+$/, '') || '/' }));
  }
  return mounts;
}

let MOUNTS = null;
const getMounts = () => (MOUNTS = MOUNTS || buildMounts());

const segMatch = (patternSegs, pathSegs) =>
  patternSegs.length === pathSegs.length && patternSegs.every((s, i) => s.startsWith(':') || s === pathSegs[i]);

/** Returns { mount, route } that Express would use, or { mount, route: null } / null. */
function findHandler(method, reqPath) {
  const pathSegs = toSegments(reqPath);
  let firstPrefixMount = null;
  for (const mt of getMounts()) {
    const n = mt.prefixSegs.length;
    if (pathSegs.length < n || !mt.prefixSegs.every((s, i) => s === pathSegs[i])) continue;
    if (!firstPrefixMount) firstPrefixMount = mt;
    const rest = pathSegs.slice(n);
    const route = mt.routes.find(r => (r.method === method || r.method === 'ALL') && segMatch(r.segs, rest));
    if (route) return { mount: mt, route };
  }
  return firstPrefixMount ? { mount: firstPrefixMount, route: null } : null;
}

const exceptionIndex = new Map();
for (const e of ROUTE_EXCEPTIONS) exceptionIndex.set(`${e.method} ${e.path}`, new Set(e.roles));

function isAllowed(role, method, reqPath) {
  if (role === 'SUPER_ADMIN') return { allowed: true };
  const handler = findHandler(method, reqPath);
  if (!handler) return { allowed: true, reason: 'no-matching-router' }; // not an API router path; leave to Express (404 etc.)
  const routerRoles = ROUTER_POLICY[handler.mount.prefix];
  if (!routerRoles) return { allowed: true, reason: 'router-not-in-policy' };
  if (routerRoles.includes('*') || routerRoles.includes(role)) return { allowed: true };
  if (handler.route) {
    const roles = exceptionIndex.get(`${method} ${handler.route.full}`);
    if (roles && roles.has(role)) return { allowed: true };
  }
  return { allowed: false, mount: handler.mount.prefix, route: handler.route ? handler.route.full : null };
}

async function rbacGuard(req, res, next) {
  try {
    if (req.method === 'OPTIONS' || req.method === 'HEAD') return next();
    const token = extractToken(req);
    if (!token) return next(); // public route or router returns 401

    if (!req.user || !req._authResolved) {
      const ok = await resolveAuthenticatedUser(req, token);
      if (!ok) return next(); // invalid/expired token -> router's verifyToken returns the usual 401
    }

    const role = String(req.user?.role || '').toUpperCase();
    const decision = isAllowed(role, req.method.toUpperCase(), req.path);
    if (decision.allowed) return next();

    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: 'You do not have permission to perform this action.'
    }, HTTP_STATUS.FORBIDDEN);
  } catch (err) {
    // Never take the API down because of the guard itself; log and continue with normal handling.
    console.warn('rbacGuard error:', err?.message || err);
    return next();
  }
}

module.exports = { rbacGuard, isAllowed, findHandler, getMounts };
