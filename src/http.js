/**
 * Thin HTTP layer for the TradingView alerts API.
 *
 * The API always answers HTTP 200 and puts the real outcome in the body as
 * `{"s":"ok"|"error"}`, so status codes alone are meaningless here and every
 * response has to be inspected.
 */
import { config } from './config.js';

export const ALERTS_BASE = 'https://pricealerts.tradingview.com';
export const PINE_BASE = 'https://pine-facade.tradingview.com';
export const SYMBOL_SEARCH = 'https://symbol-search.tradingview.com/symbol_search/v3/';

export class TradingViewError extends Error {
  constructor(message, { code, endpoint, body } = {}) {
    super(message);
    this.name = 'TradingViewError';
    this.code = code;
    this.endpoint = endpoint;
    this.body = body;
  }
}

export class SessionExpiredError extends TradingViewError {
  constructor(endpoint) {
    super(
      'TradingView rejected the session (unauthorized). Session cookies expire, and ' +
        'logging in elsewhere can invalidate them.\n\n' +
        'Fix: log in to tradingview.com, open DevTools > Application > Cookies, and copy ' +
        'fresh values for sessionid, sessionid_sign, device_t and tv_ecuid into your ' +
        'MCP client env or auth.json.',
      { code: 'unauthorized', endpoint }
    );
    this.name = 'SessionExpiredError';
  }
}

function browserHeaders(auth, extra = {}) {
  return {
    accept: '*/*',
    'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
    origin: 'https://www.tradingview.com',
    referer: 'https://www.tradingview.com/',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
    'user-agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
    Cookie: auth.cookie,
    ...extra,
  };
}

/**
 * Query string the alerts endpoints expect. `user_id` is deliberately absent: the
 * session cookie already identifies the account, and the API accepts requests
 * without it.
 */
export function alertQuery(auth, extra = {}) {
  return new URLSearchParams({
    log_username: auth.username,
    maintenance_unset_reason: 'initial_operated',
    build_time: auth.buildTime,
    ...extra,
  }).toString();
}

async function readJson(res, endpoint) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    if (/<!DOCTYPE|<html/i.test(text)) {
      throw new SessionExpiredError(endpoint);
    }
    throw new TradingViewError(
      `${endpoint} returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`,
      { endpoint, body: text.slice(0, 500) }
    );
  }
}

/** Turn the API's `{s:"error"}` envelope into a typed error. */
function assertOk(data, endpoint) {
  if (data?.s === 'ok') return data;

  const code = data?.err?.code ?? data?.errmsg ?? 'unknown';
  if (String(code).includes('unauthorized')) throw new SessionExpiredError(endpoint);
  if (String(code).includes('no_such_endpoint')) {
    throw new TradingViewError(`Endpoint ${endpoint} does not exist on this API.`, {
      code: 'no_such_endpoint',
      endpoint,
    });
  }
  throw new TradingViewError(`${endpoint} failed: ${JSON.stringify(data?.err ?? data)}`, {
    code,
    endpoint,
    body: data,
  });
}

async function request(url, { method = 'GET', headers, body, endpoint }) {
  let lastErr;
  for (let attempt = 0; attempt <= config.maxRetries; attempt += 1) {
    try {
      const res = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(config.requestTimeoutMs),
      });
      return { res, data: await readJson(res, endpoint) };
    } catch (err) {
      // A rejected session will never succeed on retry.
      if (err instanceof SessionExpiredError) throw err;
      lastErr = err;
      if (attempt === config.maxRetries) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastErr;
}

/** POST to an alerts endpoint. Returns the unwrapped `r` payload. */
export async function postAlerts(auth, endpoint, payload) {
  const url = `${ALERTS_BASE}/${endpoint}?${alertQuery(auth)}`;
  const { data } = await request(url, {
    method: 'POST',
    headers: browserHeaders(auth, { 'content-type': 'text/plain;charset=UTF-8' }),
    body: JSON.stringify(payload),
    endpoint,
  });
  return assertOk(data, endpoint).r;
}

/** GET an alerts endpoint. Returns the unwrapped `r` payload. */
export async function getAlerts(auth, endpoint, extraQuery = {}) {
  const url = `${ALERTS_BASE}/${endpoint}?${alertQuery(auth, extraQuery)}`;
  const { data } = await request(url, {
    method: 'GET',
    headers: browserHeaders(auth),
    endpoint,
  });
  return assertOk(data, endpoint).r;
}

/** GET a pine-facade endpoint. This API returns bare JSON, not the `{s,r}` envelope. */
export async function getPine(auth, pathname) {
  const url = `${PINE_BASE}${pathname}`;
  const res = await fetch(url, {
    headers: browserHeaders(auth),
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  });
  if (res.status === 401 || res.status === 403) throw new SessionExpiredError(pathname);
  if (!res.ok) {
    throw new TradingViewError(`pine-facade ${pathname} failed: HTTP ${res.status}`, {
      endpoint: pathname,
    });
  }
  return res.json();
}
