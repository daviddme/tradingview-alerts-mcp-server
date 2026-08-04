import { describe, it, expect } from 'vitest';
import {
  parseSymbolToken,
  buildSymbolToken,
  normalizeAlert,
  filterAlerts,
  alertTitle,
  summarise,
} from '../src/format.js';

const rawAlert = {
  alert_id: 1745898790,
  symbol: '={"symbol":"BYBIT:RUNEUSDT.P","adjustment":"splits","currency-id":"XTVCUSDT"}',
  resolution: '15',
  type: 'strategy',
  active: true,
  message: 'order {{strategy.order.action}}',
  web_hook: 'https://example.com/hook',
  popup: true,
  email: false,
  mobile_push: true,
  sms_over_email: false,
  expiration: '2026-09-04T15:47:30Z',
  auto_deactivate: false,
  create_time: '2026-08-04T15:47:30Z',
  last_fire_time: null,
  last_stop_reason: null,
  last_error: null,
  condition: {
    series: [{ pine_id: 'USER;abc123', pine_version: '1.0' }],
  },
  presentation_data: { studies: { a: { description: 'My Strategy' } } },
};

describe('parseSymbolToken', () => {
  it('unwraps the =-prefixed JSON symbol token', () => {
    expect(parseSymbolToken(rawAlert.symbol)).toEqual({
      symbol: 'BYBIT:RUNEUSDT.P',
      currencyId: 'XTVCUSDT',
      session: null,
    });
  });

  it('survives a plain string or malformed token', () => {
    expect(parseSymbolToken('BINANCE:BTCUSDT').symbol).toBe('BINANCE:BTCUSDT');
    expect(parseSymbolToken('={not json').symbol).toBe('={not json');
    expect(parseSymbolToken(undefined).symbol).toBe(null);
  });

  it('round-trips with buildSymbolToken', () => {
    const token = buildSymbolToken('BYBIT:BTCUSDT.P', 'XTVCUSDT');
    expect(parseSymbolToken(token)).toEqual({
      symbol: 'BYBIT:BTCUSDT.P',
      currencyId: 'XTVCUSDT',
      session: 'regular',
    });
  });
});

describe('normalizeAlert', () => {
  it('flattens the raw alert into a usable shape', () => {
    const a = normalizeAlert(rawAlert);
    expect(a.alert_id).toBe(1745898790);
    expect(a.symbol).toBe('BYBIT:RUNEUSDT.P');
    expect(a.currency_id).toBe('XTVCUSDT');
    expect(a.pine_id).toBe('USER;abc123');
    expect(a.pine_version).toBe('1.0');
    expect(a.title).toBe('My Strategy');
    expect(a.web_hook).toBe('https://example.com/hook');
    expect(a.notifications).toEqual({
      popup: true,
      email: false,
      mobile_push: true,
      sms_over_email: false,
    });
  });

  it('maps active to a readable status', () => {
    expect(normalizeAlert({ ...rawAlert, active: true }).status).toBe('active');
    expect(normalizeAlert({ ...rawAlert, active: false }).status).toBe('paused');
  });

  it('does not carry presentation noise through', () => {
    const a = normalizeAlert(rawAlert);
    expect(a).not.toHaveProperty('presentation_data');
    expect(a).not.toHaveProperty('condition');
  });

  it('handles a bare price alert with no pine series', () => {
    const a = normalizeAlert({ alert_id: 1, active: false, type: 'price', symbol: 'X' });
    expect(a.pine_id).toBe(null);
    expect(a.status).toBe('paused');
  });

  it('falls back to name when there is no study description', () => {
    expect(alertTitle({ name: 'Fallback' })).toBe('Fallback');
    expect(alertTitle({})).toBe(null);
  });
});

describe('filterAlerts', () => {
  const alerts = [
    normalizeAlert({ ...rawAlert, alert_id: 1, active: true }),
    normalizeAlert({
      ...rawAlert,
      alert_id: 2,
      active: false,
      symbol: '={"symbol":"BINANCE:ETHUSDT","currency-id":"XTVCUSDT"}',
      presentation_data: { studies: { a: { description: 'Other Thing' } } },
    }),
  ];

  it('filters by symbol substring, case-insensitively', () => {
    expect(filterAlerts(alerts, { symbol: 'rune' }).map((a) => a.alert_id)).toEqual([1]);
    expect(filterAlerts(alerts, { symbol: 'BINANCE' }).map((a) => a.alert_id)).toEqual([2]);
  });

  it('filters by status', () => {
    expect(filterAlerts(alerts, { status: 'active' }).map((a) => a.alert_id)).toEqual([1]);
    expect(filterAlerts(alerts, { status: 'paused' }).map((a) => a.alert_id)).toEqual([2]);
  });

  it('filters by title or message text', () => {
    expect(filterAlerts(alerts, { name: 'other' }).map((a) => a.alert_id)).toEqual([2]);
  });

  it('filters by explicit alert_id', () => {
    expect(filterAlerts(alerts, { alert_id: 2 }).map((a) => a.alert_id)).toEqual([2]);
  });

  it('returns everything when no filter is given', () => {
    expect(filterAlerts(alerts, {})).toHaveLength(2);
  });

  it('combines filters as AND', () => {
    expect(filterAlerts(alerts, { symbol: 'rune', status: 'paused' })).toHaveLength(0);
  });
});

describe('summarise', () => {
  it('reduces alerts to the fields a listing needs', () => {
    const [s] = summarise([normalizeAlert(rawAlert)]);
    expect(Object.keys(s).sort()).toEqual(
      ['alert_id', 'resolution', 'status', 'symbol', 'title'].sort()
    );
  });
});
