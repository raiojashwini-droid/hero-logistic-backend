require('dotenv').config();

const configuredJwtSecret = process.env.JWT_SECRET;

if (process.env.NODE_ENV === 'production' && (!configuredJwtSecret || configuredJwtSecret.length < 32)) {
  throw new Error('JWT_SECRET must be set (min 32 chars) in production');
}

if (!configuredJwtSecret) {
  console.warn('JWT_SECRET is not set; using a development-only secret.');
}

const JWT_SECRET = configuredJwtSecret || 'development-only-jwt-secret-do-not-use-in-production';

// Access token lifetime. Long enough for a full working shift, so a user filling in a long form
// (e.g. Create Load) is not logged out mid-way. JWT_EXPIRES_IN in the environment still overrides it.
const DEFAULT_JWT_EXPIRES_IN = '12h';
const JWT_EXPIRES_IN = (process.env.JWT_EXPIRES_IN || '').trim() || DEFAULT_JWT_EXPIRES_IN;

// Same lifetime in milliseconds, for the accessToken cookie's maxAge.
// Accepts the formats used here: a plain number of seconds, or a number with s / m / h / d.
const toMilliseconds = (value) => {
  const match = /^(\d+)\s*(s|m|h|d)?$/i.exec(String(value).trim());
  if (!match) return 12 * 60 * 60 * 1000;
  const amount = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();
  const factor = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 }[unit];
  return amount * factor;
};
const ACCESS_TOKEN_MAX_AGE_MS = toMilliseconds(JWT_EXPIRES_IN);

module.exports = { JWT_SECRET, JWT_EXPIRES_IN, ACCESS_TOKEN_MAX_AGE_MS };
