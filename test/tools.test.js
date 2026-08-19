import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTools } from '../src/tools.js';
import { loadAuth, AuthError } from '../src/config.js';

/**
 * Tools are exercised against a stubbed fetch, so the whole suite runs offline and
 * never touches a real account.
 */
const AUTH = { username: 'tester', buildTime: '2026-01-01T00:00:00', cookie: 'sessionid=x' };

let alertsOnAccount;
let calls;

/** Minimal in-memory stand-in for the TradingView alerts API. */
function installFetchStub() {
  calls = [];
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url: u, body });
    const json = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });

    if (u.includes('/list_alerts')) return json({ s: 'ok', r: alertsOnAccount });
    if (u.includes('/stop_alerts')) {
      for (const a of alertsOnAccount) {
        if (body.payload.alert_ids.includes(a.alert_id)) a.active = false;
      }
      return json({ s: 'ok', r: null });
    }
    if (u.includes('/restart_alerts')) {
      for (const a of alertsOnAccount) {
        if (body.payload.alert_ids.includes(a.alert_id)) a.active = true;
      }
      return json({ s: 'ok', r: null });
    }
    if (u.includes('/delete_alerts')) {
      alertsOnAccount = alertsOnAccount.filter((a) => !body.payload.alert_ids.includes(a.alert_id));
      return json({ s: 'ok', r: null });
    }
    if (u.includes('/list_fires')) {
      // The live endpoint only exists as POST with body {"payload":{}}; GET
      // answers no_such_endpoint.
      if (opts.method !== 'POST') return json({ s: 'error', err: { code: 'no_such_endpoint' } });
      return json({ s: 'ok', r: [{ alert_id: 1, fire_time: 'x' }] });
    }
    throw new Error(`unstubbed ${u}`);
  });
}

const alert = (id, active, symbol = 'BYBIT:BTCUSDT.P') => ({
  alert_id: id,
  active,
  resolution: '15',
  type: 'strategy',
  symbol: `={"symbol":"${symbol}","currency-id":"XTVCUSDT"}`,
  presentation_data: { studies: { a: { description: `Alert ${id}` } } },
});

let tools;
beforeEach(() => {
  alertsOnAccount = [alert(1, true), alert(2, false), alert(3, true, 'BINANCE:ETHUSDT')];
  installFetchStub();
  tools = createTools({ getAuth: () => AUTH });
  // confirmState polls with real timers; make those instant.
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn) => {
    fn();
    return 0;
  });
});
afterEach(() => vi.restoreAllMocks());

describe('list_alerts', () => {
  it('reports account totals and a compact summary by default', async () => {
    const res = await tools.list_alerts({});
    expect(res.total_on_account).toBe(3);
    expect(res.active).toBe(2);
    expect(res.paused).toBe(1);
    expect(res.alerts[0]).not.toHaveProperty('web_hook');
  });

  it('includes full detail on request', async () => {
    const res = await tools.list_alerts({ include_details: true });
    expect(res.alerts[0]).toHaveProperty('web_hook');
    expect(res.alerts[0]).toHaveProperty('pine_id');
  });

  it('filters by symbol and status', async () => {
    expect((await tools.list_alerts({ symbol: 'ETHUSDT' })).returned).toBe(1);
    expect((await tools.list_alerts({ status: 'paused' })).returned).toBe(1);
  });
});

describe('targeting rules', () => {
  it('refuses to act on everything when no target is given', async () => {
    await expect(tools.pause_alerts({})).rejects.toThrow(/Refusing to act on every alert/);
    await expect(tools.delete_alerts({})).rejects.toThrow(/Refusing to act on every alert/);
  });

  it('errors on an unknown alert_id instead of silently doing nothing', async () => {
    await expect(tools.delete_alerts({ alert_ids: [999] })).rejects.toThrow(/No alert with id 999/);
  });

  it('errors when a filter matches nothing, reporting the account size', async () => {
    await expect(tools.pause_alerts({ symbol: 'DOGE' })).rejects.toThrow(/No alerts matched/);
    await expect(tools.pause_alerts({ symbol: 'DOGE' })).rejects.toThrow(/3 alert\(s\)/);
  });
});

describe('pause_alerts', () => {
  it('pauses by id and confirms the settled state', async () => {
    const res = await tools.pause_alerts({ alert_ids: [1] });
    expect(res.action).toBe('paused');
    expect(res.count).toBe(1);
    expect(res.confirmed).toBe(true);
    expect(alertsOnAccount.find((a) => a.alert_id === 1).active).toBe(false);
  });

  it('hits the stop_alerts endpoint', async () => {
    await tools.pause_alerts({ alert_ids: [1] });
    expect(calls.some((c) => c.url.includes('/stop_alerts'))).toBe(true);
  });

  it('pauses every match of a filter', async () => {
    const res = await tools.pause_alerts({ status: 'active' });
    expect(res.count).toBe(2);
    expect(alertsOnAccount.every((a) => !a.active)).toBe(true);
  });

  it('reports how many were already paused', async () => {
    expect((await tools.pause_alerts({ alert_ids: [2] })).already_paused).toBe(1);
  });
});

describe('resume_alerts', () => {
  it('resumes by id via restart_alerts', async () => {
    const res = await tools.resume_alerts({ alert_ids: [2] });
    expect(res.action).toBe('resumed');
    expect(res.confirmed).toBe(true);
    expect(calls.some((c) => c.url.includes('/restart_alerts'))).toBe(true);
    expect(alertsOnAccount.find((a) => a.alert_id === 2).active).toBe(true);
  });

  it('resumes all paused alerts when filtered by status', async () => {
    await tools.resume_alerts({ status: 'paused' });
    expect(alertsOnAccount.every((a) => a.active)).toBe(true);
  });
});

describe('delete_alerts', () => {
  it('deletes by id and reports what remains', async () => {
    const res = await tools.delete_alerts({ alert_ids: [1] });
    expect(res.count).toBe(1);
    expect(res.remaining_on_account).toBe(2);
    expect(alertsOnAccount.map((a) => a.alert_id)).toEqual([2, 3]);
  });

  it('deletes every match of a symbol filter', async () => {
    const res = await tools.delete_alerts({ symbol: 'BYBIT' });
    expect(res.count).toBe(2);
    expect(alertsOnAccount.map((a) => a.alert_id)).toEqual([3]);
  });

  it('warns that deletion is permanent', async () => {
    expect((await tools.delete_alerts({ alert_ids: [1] })).note).toMatch(/permanent/i);
  });
});

describe('error mapping', () => {
  it('turns an unauthorized envelope into an actionable message', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ s: 'error', err: { code: 'unauthorized' } }),
    }));
    await expect(tools.list_alerts({})).rejects.toThrow(/session/i);
    await expect(tools.list_alerts({})).rejects.toThrow(/DevTools/);
  });

  it('detects an HTML login page as an expired session', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '<!DOCTYPE html><html>login</html>',
    }));
    await expect(tools.list_alerts({})).rejects.toThrow(/session/i);
  });
});

describe('loadAuth', () => {
  const ENV = ['TV_SESSIONID', 'TV_SESSIONID_SIGN', 'TV_DEVICE_T', 'TV_ECUID', 'TV_USERNAME'];
  afterEach(() => ENV.forEach((k) => delete process.env[k]));

  it('builds the cookie header from environment variables', () => {
    process.env.TV_SESSIONID = 'a';
    process.env.TV_SESSIONID_SIGN = 'b';
    process.env.TV_DEVICE_T = 'c';
    process.env.TV_ECUID = 'd';
    process.env.TV_USERNAME = 'me';
    const auth = loadAuth({ authPath: '/nonexistent/auth.json' });
    expect(auth.cookie).toBe('sessionid=a; sessionid_sign=b; device_t=c; tv_ecuid=d');
    expect(auth.username).toBe('me');
  });

  it('names the missing cookies and how to find them', () => {
    try {
      loadAuth({ authPath: '/nonexistent/auth.json' });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect(err.message).toMatch(/TV_SESSIONID/);
      expect(err.message).toMatch(/DevTools/);
    }
  });
});
