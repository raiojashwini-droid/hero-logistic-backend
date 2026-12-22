const jwt = require('jsonwebtoken');
const { HTTP_STATUS, ERROR_CODES } = require('../config/constants');
const { sendError } = require('../utils/apiResponse');
const { JWT_SECRET } = require('../config/env');

/**
 * Reads the access token: Authorization Bearer header first, then the HttpOnly cookie.
 */
const extractToken = (req) => {
  // 1. Explicit Authorization Bearer header takes top precedence (SPA active session)
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    const candidate = req.headers.authorization.split(' ')[1];
    if (candidate && candidate.trim() && candidate !== 'null' && candidate !== 'undefined') {
      return candidate.trim();
    }
  }
  // 2. Fallback to HttpOnly cookie only if Authorization header is not provided
  if (req.cookies?.accessToken) return req.cookies.accessToken;
  return null;
};

/**
 * Verifies the token and fills req.user / req.tenantId from the database user.
 * Returns true on success, false if the token is invalid or expired.
 * The result is remembered on req so a second call for the same request does no extra work.
 */
const resolveAuthenticatedUser = async (req, token) => {
  if (req._authResolved && req._authToken === token && req.user) return true;

  let decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch (e) {
    return false;
  }
  const userId = decoded.userId || decoded.id;
  req.user = { ...decoded, id: userId, userId };

  try {
    const prisma = require('../utils/prismaClient');
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        customRole: {
          include: {
            permissions: true
          }
        }
      }
    });
    if (dbUser) {
      req.user.companyId = dbUser.companyId || req.user.companyId || null;
      req.user.tenantId = dbUser.companyId || req.user.tenantId || null;
      req.user.branchId = dbUser.branchId || null;
      req.user.role = dbUser.role || req.user.role;
      req.user.permissions = dbUser.customRole?.permissions?.map(p => p.actionString) || [];
    }
  } catch (userDbErr) {
    console.warn('Auth middleware dbUser lookup warning:', userDbErr?.message || userDbErr);
  }

  req.tenantId = req.user?.companyId || req.user?.tenantId || null;
  req.companyId = req.tenantId;
  req._authResolved = true;
  req._authToken = token;
  return true;
};

exports.extractToken = extractToken;
exports.resolveAuthenticatedUser = resolveAuthenticatedUser;

/**
 * Verifies JWT from HttpOnly cookie or Authorization Bearer header
 */
exports.verifyToken = async (req, res, next) => {
  const token = extractToken(req);

  if (!token) {
    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: 'Access token is required.'
    }, HTTP_STATUS.UNAUTHORIZED);
  }

  const ok = await resolveAuthenticatedUser(req, token);
  if (!ok) {
    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: 'Invalid or expired access token.'
    }, HTTP_STATUS.UNAUTHORIZED);
  }
  next();
};

/**
 * Checks if user has required roles/permissions
 * Usage: router.get('/something', verifyToken, requirePermission('platform.dashboard.view'), controller.method)
 */
exports.requirePermission = (requiredPermission) => {
  return (req, res, next) => {
    // Basic implementation: assuming req.user.permissions is an array of strings
    if (req.user && req.user.permissions && req.user.permissions.includes(requiredPermission)) {
      return next();
    }
    
    // Also allow SUPER_ADMIN to bypass
    if (req.user && req.user.role === 'SUPER_ADMIN') {
      return next();
    }

    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: 'You do not have permission to perform this action.',
      details: { requiredPermission }
    }, HTTP_STATUS.FORBIDDEN);
  };
};

/**
 * Checks if user has permission to perform a specific action on a module
 * Usage: router.post('/jobs', verifyToken, requireActionPermission('Create / Edit Loads', 'Create'), ...)
 */
exports.requireActionPermission = (moduleName, actionName) => {
  return async (req, res, next) => {
    if (!req.user) {
      return sendError(res, {
        code: ERROR_CODES.UNAUTHORIZED_ACCESS,
        message: 'Authentication required.'
      }, HTTP_STATUS.UNAUTHORIZED);
    }

    const role = (req.user.role || '').toUpperCase().trim();
    if (role === 'SUPER_ADMIN' || role === 'SUPER ADMIN') {
      return next();
    }

    // Resolve user's actual permissions map
    let permissionsMap = req.user.permissionsMap;
    if (!permissionsMap) {
      try {
        const prisma = require('../utils/prismaClient');
        const roleSlug = req.user.role;
        let roleRecord = null;
        if (req.user.companyId) {
          roleRecord = await prisma.customRole.findFirst({
            where: {
              OR: [{ slug: roleSlug }, { name: roleSlug }],
              companyId: req.user.companyId
            },
            include: { permissions: true }
          });
        }
        if (!roleRecord) {
          roleRecord = await prisma.customRole.findFirst({
            where: {
              OR: [{ slug: roleSlug }, { name: roleSlug }],
              companyId: null,
              isSystem: true
            },
            include: { permissions: true }
          });
        }

        permissionsMap = {};
        if (roleRecord?.permissions) {
          roleRecord.permissions.forEach(p => {
            try {
              permissionsMap[p.module] = JSON.parse(p.actionString);
            } catch (e) {
              permissionsMap[p.module] = p.actionString;
            }
          });
        }
        req.user.permissionsMap = permissionsMap;
      } catch (e) {
        permissionsMap = {};
      }
    }

    // Policy for Driver creating/editing loads:
    // If user is DRIVER, creating/editing loads requires explicit permission on 'Create / Edit Loads'
    if (role.includes('DRIVER') && (moduleName === 'Create / Edit Loads' || moduleName === 'Loads')) {
      const loadPerms = permissionsMap?.['Create / Edit Loads'] || permissionsMap?.['Loads & Bookings'];
      const hasPerm = loadPerms && loadPerms[actionName] === true;
      if (!hasPerm) {
        return sendError(res, {
          code: ERROR_CODES.UNAUTHORIZED_ACCESS,
          message: `Access denied: Driver lacks '${actionName}' permission on '${moduleName}'. Owner Driver privileges required.`
        }, HTTP_STATUS.FORBIDDEN);
      }
      return next();
    }

    // General module permission check
    const modPerms = permissionsMap?.[moduleName];
    if (modPerms && typeof modPerms === 'object' && modPerms[actionName] === false) {
      return sendError(res, {
        code: ERROR_CODES.UNAUTHORIZED_ACCESS,
        message: `Access denied: ${actionName} permission disabled for ${moduleName}.`
      }, HTTP_STATUS.FORBIDDEN);
    }

    return next();
  };
};

/**
 * Checks if user has any of the allowed roles
 * Usage: router.get('/sales', verifyToken, requireRole('SUPER_ADMIN', 'SALES'), ...)
 */
exports.requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return sendError(res, {
        code: ERROR_CODES.UNAUTHORIZED_ACCESS,
        message: 'Authentication required.'
      }, HTTP_STATUS.UNAUTHORIZED);
    }

    if (req.user.role === 'SUPER_ADMIN' || allowedRoles.includes(req.user.role)) {
      return next();
    }

    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: `Access denied. Requires one of roles: ${allowedRoles.join(', ')}`
    }, HTTP_STATUS.FORBIDDEN);
  };
};

/**
 * Ensures user is authenticated for Sales domain
 * Sets salesScope: 'TEAM' for SALES_FULL_ACCESS / SUPER_ADMIN or 'OWN' for SALES_REP
 */
exports.requireSalesAccess = (req, res, next) => {
  if (!req.user) {
    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: 'Authentication required for Sales Portal.'
    }, HTTP_STATUS.UNAUTHORIZED);
  }

  const role = req.user.role;
  const accessProfile = req.user.accessProfile;

  if (role === 'SUPER_ADMIN' || role === 'COMPANY_ADMIN' || accessProfile === 'SALES_FULL_ACCESS' || role === 'YARD' || role === 'YARD_ATTENDANT' || role === 'WAREHOUSE' || role === 'DRIVER') {
    req.salesScope = 'TEAM';
    return next();
  }

  if (role === 'SALES') {
    if (accessProfile === 'SALES_REP') {
      req.salesScope = 'OWN';
    } else {
      req.salesScope = 'TEAM';
    }
    return next();
  }

  // Fallback: Allow other authenticated roles for CRM/Sales access during flow testing
  req.salesScope = 'TEAM';
  return next();
};

/**
 * Guard to deny Sales staff from accessing operational logistics routes
 */
exports.denySalesFromLogistics = (req, res, next) => {
  if (req.user && req.user.role === 'SALES') {
    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: 'Sales staff are not authorized to perform operational logistics actions.'
    }, HTTP_STATUS.FORBIDDEN);
  }
  next();
};

/**
 * Checks if user has one of the allowed roles
 * Usage: router.get('/something', verifyToken, authorizeRoles(['WAREHOUSE', 'SUPER_ADMIN']), controller.method)
 */
exports.authorizeRoles = (roles) => {
  return (req, res, next) => {
    if (req.user && (roles.includes(req.user.role) || req.user.role === 'SUPER_ADMIN' || req.user.role === 'COMPANY_ADMIN')) {
      return next();
    }
    
    return sendError(res, {
      code: ERROR_CODES.UNAUTHORIZED_ACCESS,
      message: `Access denied. Role ${req.user?.role || 'Unknown'} is not authorized for this action.`
    }, HTTP_STATUS.FORBIDDEN);
  };
};
