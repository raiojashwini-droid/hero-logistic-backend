require('dotenv').config();

const configuredJwtSecret = process.env.JWT_SECRET;

if (process.env.NODE_ENV === 'production' && (!configuredJwtSecret || configuredJwtSecret.length < 32)) {
  throw new Error('JWT_SECRET must be set (min 32 chars) in production');
}

if (!configuredJwtSecret) {
  console.warn('JWT_SECRET is not set; using a development-only secret.');
}

const JWT_SECRET = configuredJwtSecret || 'development-only-jwt-secret-do-not-use-in-production';

module.exports = { JWT_SECRET };
