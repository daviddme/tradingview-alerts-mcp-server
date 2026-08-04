/**
 * Credential and configuration loading.
 *
 * TradingView has no alert API key. Authentication is a logged-in browser session,
 * so the server replays four session cookies. They are read from the environment
 * first (the normal way to configure an MCP server) and fall back to a local
 * auth.json, which is gitignored and must never be committed.
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..');

/**
 * The cookies that together authenticate a TradingView session, mapped to their
 * environment variable names. Mapped explicitly rather than derived, because the
 * `tv_ecuid` cookie would otherwise generate the confusing name `TV_TV_ECUID`.
 */
const COOKIE_ENV = {
  sessionid: 'TV_SESSIONID',
  sessionid_sign: 'TV_SESSIONID_SIGN',
  device_t: 'TV_DEVICE_T',
  tv_ecuid: 'TV_ECUID',
};
const COOKIE_KEYS = Object.keys(COOKIE_ENV);

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

function fromEnv() {
  const out = {};
  for (const [key, envName] of Object.entries(COOKIE_ENV)) {
    const value = process.env[envName];
    if (value) out[key] = value;
  }
  if (process.env.TV_USERNAME) out.username = process.env.TV_USERNAME;
  if (process.env.TV_BUILD_TIME) out.build_time = process.env.TV_BUILD_TIME;
  return out;
}

function fromFile(authPath) {
  if (!existsSync(authPath)) return {};
  try {
    return JSON.parse(readFileSync(authPath, 'utf8'));
  } catch (err) {
    throw new AuthError(`${authPath} exists but is not valid JSON: ${err.message}`);
  }
}

/**
 * Resolve credentials. Environment wins over file so a client config can override a
 * stale file without editing it.
 */
export function loadAuth({ authPath = process.env.TV_AUTH_FILE || path.join(ROOT, 'auth.json') } = {}) {
  const merged = { ...fromFile(authPath), ...fromEnv() };

  const missing = COOKIE_KEYS.filter((k) => !merged[k]);
  if (missing.length) {
    throw new AuthError(
      `Missing TradingView session cookie(s): ${missing.join(', ')}.\n\n` +
        `Set them as environment variables (${missing
          .map((m) => COOKIE_ENV[m])
          .join(', ')}) in your MCP client config, or create ${authPath} from ` +
        `auth.example.json.\n\n` +
        `To find them: log in to tradingview.com, open DevTools > Application > Cookies, ` +
        `and copy sessionid, sessionid_sign, device_t and tv_ecuid.`
    );
  }
  if (!merged.username) {
    throw new AuthError(
      'Missing TradingView username. Set TV_USERNAME or add "username" to auth.json. ' +
        'This is your TradingView profile name, which the alerts API sends as log_username.'
    );
  }

  return {
    username: merged.username,
    // Sent as a query param by the web app. Not validated by the API, but included
    // so requests match what a real browser session sends.
    buildTime: merged.build_time || '2026-07-31T09:00:10',
    cookie: COOKIE_KEYS.map((k) => `${k}=${merged[k]}`).join('; '),
  };
}

export const config = {
  requestTimeoutMs: Number(process.env.TV_REQUEST_TIMEOUT_MS || 30_000),
  maxRetries: Number(process.env.TV_MAX_RETRIES || 2),
  // Default expiry for new alerts. TradingView caps how far ahead alerts may be set;
  // 31 days matches what the web app requests for a strategy alert.
  defaultExpirationDays: Number(process.env.TV_DEFAULT_EXPIRATION_DAYS || 31),
};
