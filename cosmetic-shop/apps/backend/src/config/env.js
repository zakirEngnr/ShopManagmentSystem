import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

const NODE_ENV = optional('NODE_ENV', 'development');

const PORT_RAW = optional('PORT', '4000');
const PORT = Number(PORT_RAW);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error(`Invalid PORT: ${PORT_RAW}`);
}

const HOST = optional('HOST', '127.0.0.1');
if (typeof HOST !== 'string' || HOST.trim() === '') {
  throw new Error('HOST must be a non-empty hostname or IP address');
}

const JWT_SECRET = required('JWT_SECRET');

// Values that must never be used as a signing key, in any environment.
//
// These are the values shipped in .env.example (past and present) and other
// well known defaults. They are rejected outright - the application never
// starts with one of them, not even with a warning, because a running
// application with a known signing key lets anyone forge a valid session.
const KNOWN_JWT_SECRET_VALUES = [
  '4e282daeb2ec134b89026155b58cf5ce32eccf14ae03011b538042c38af54aa2182dd93a', // previous .env.example value
  'CHANGE_ME_generate_with_node_-e_crypto_randomBytes_48_hex', // current .env.example placeholder
  'REPLACE_WITH_REAL_SECRET_VALUE_FOR_DEVELOPMENT_12345', // a placeholder used in tests and docs
];

// Common default values that must never be used as a signing key.
const COMMON_DEFAULT_JWT_SECRETS = [
  'secret',
  'your-secret-key',
  'your-256-bit-secret',
  'supersecret',
  'super-secret',
  'password',
  'jwt_secret',
  'jwt-secret',
  'change_me',
  'changeme',
  'dev-secret',
  'dev_secret',
];

// A JWT secret must be a non-empty, sufficiently long, random looking string.
// The validation is the same in every environment: tests use strong secrets on
// purpose, and a test configuration can never weaken the production check.
// No secret is ever logged, printed or returned.
if (JWT_SECRET.trim() === '') {
  throw new Error('JWT_SECRET must not be empty or whitespace-only');
}
if (JWT_SECRET !== JWT_SECRET.trim()) {
  throw new Error('JWT_SECRET must not have leading or trailing whitespace');
}

for (const known of KNOWN_JWT_SECRET_VALUES) {
  if (JWT_SECRET === known) {
    throw new Error('JWT_SECRET is a known example or placeholder value; generate a unique secret');
  }
}

for (const common of COMMON_DEFAULT_JWT_SECRETS) {
  if (JWT_SECRET.toLowerCase() === common.toLowerCase()) {
    throw new Error('JWT_SECRET is a common default value; generate a unique secret');
  }
}

if (JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters');
}

if (JWT_SECRET.includes('CHANGE') || JWT_SECRET.includes('dev-secret') || JWT_SECRET.includes('dev_secret')) {
  throw new Error('JWT_SECRET appears to be a placeholder; generate a real secret');
}

const secretUpper = JWT_SECRET.toUpperCase();
if (
  secretUpper.includes('REPLACE_WITH') ||
  secretUpper.includes('PLACEHOLDER') ||
  secretUpper.includes('EXAMPLE')
) {
  throw new Error('JWT_SECRET appears to be a placeholder; generate a real secret');
}

// A real secret is not a single repeated character or an obvious pattern.
const uniqueChars = new Set(JWT_SECRET).size;
if (uniqueChars < 4) {
  throw new Error('JWT_SECRET is too weak; use a cryptographically random value');
}

export const env = Object.freeze({
  NODE_ENV,
  IS_PROD: NODE_ENV === 'production',
  PORT,
  HOST,
  DATABASE_URL: required('DATABASE_URL'),
  JWT_SECRET,
  UPLOAD_DIR: optional('UPLOAD_DIR', './uploads'),
});

export default env;
