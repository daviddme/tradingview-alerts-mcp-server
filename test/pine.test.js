import { describe, it, expect } from 'vitest';
import {
  buildInputs,
  applyInputOverrides,
  formatInputSummary,
  findScript,
} from '../src/pine.js';
import { buildStrategyPayload } from '../src/alerts.js';
import { parseTvSymbol } from '../src/symbols.js';

/**
 * Mirrors the real translate response: the useful metadata sits at
 * `result.metaInfo`, and the inputs array starts with four hidden internal entries
 * before the user-visible in_N ones.
 */
const translate = {
  success: true,
  result: {
    metaInfo: {
      inputs: [
        { id: 'text', type: 'text', isHidden: true, defval: 'COMPILED_SCRIPT_BLOB' },
        { id: 'pineId', type: 'text', isHidden: true, defval: '' },
        { id: 'pineVersion', type: 'text', isHidden: true, defval: '' },
        { id: 'pineFeatures', type: 'text', isHidden: true, defval: '{"strategy":1,"ta":1}' },
        { id: 'in_0', type: 'integer', isHidden: false, defval: 14 },
        { id: 'in_1', type: 'integer', isHidden: false, defval: 70 },
        { id: 'in_2', type: 'bool', isHidden: false, defval: true },
      ],
      defaults: {
        inputs: { __profile: false, in_0: 14, in_1: 70, in_2: true },
      },
    },
  },
};

describe('buildInputs', () => {
  it('reads defaults from result.metaInfo, which is where they actually live', () => {
    const inputs = buildInputs(translate);
    expect(inputs.in_0).toBe(14);
    expect(inputs.in_1).toBe(70);
    expect(inputs.in_2).toBe(true);
    expect(inputs.__profile).toBe(false);
  });

  it('never maps a hidden internal input into in_0', () => {
    // The regression that matters: indexing metaInfo.inputs positionally puts the
    // compiled script blob in in_0, producing an alert that is accepted and never fires.
    const inputs = buildInputs(translate);
    expect(inputs.in_0).not.toBe('COMPILED_SCRIPT_BLOB');
    expect(Object.values(inputs)).not.toContain('COMPILED_SCRIPT_BLOB');
  });

  it('prefers the script\'s own declared pineFeatures', () => {
    expect(buildInputs(translate).pineFeatures).toBe('{"strategy":1,"ta":1}');
  });

  it('falls back to a generic pineFeatures when the script declares none', () => {
    const t = { result: { metaInfo: { inputs: [], defaults: { inputs: { in_0: 1 } } } } };
    expect(JSON.parse(buildInputs(t).pineFeatures)).toHaveProperty('strategy', 1);
  });

  it('accepts a top-level metaInfo shape too', () => {
    const t = { metaInfo: { inputs: [], defaults: { inputs: { in_0: 5 } } } };
    expect(buildInputs(t).in_0).toBe(5);
  });

  it('throws a clear error rather than silently returning nothing', () => {
    expect(() => buildInputs({})).toThrow(/Could not read default inputs/);
    expect(() => buildInputs({ result: { metaInfo: { defaults: { inputs: {} } } } })).toThrow(
      /Could not read default inputs/
    );
  });
});

describe('applyInputOverrides', () => {
  const base = { pineFeatures: '{}', __profile: false, in_0: 14, in_1: 70 };

  it('overrides by positional key', () => {
    expect(applyInputOverrides(base, { in_0: 21 }).in_0).toBe(21);
  });

  it('accepts a bare index and normalises it', () => {
    expect(applyInputOverrides(base, { 1: 80 }).in_1).toBe(80);
  });

  it('leaves other inputs untouched', () => {
    const out = applyInputOverrides(base, { in_0: 21 });
    expect(out.in_1).toBe(70);
  });

  it('rejects an input the script does not have, listing what exists', () => {
    expect(() => applyInputOverrides(base, { in_99: 1 })).toThrow(/in_99.*does not exist/s);
    expect(() => applyInputOverrides(base, { in_99: 1 })).toThrow(/in_0, in_1/);
  });

  it('is a no-op without overrides', () => {
    expect(applyInputOverrides(base, undefined)).toEqual(base);
  });
});

describe('formatInputSummary', () => {
  it('summarises the leading numeric inputs', () => {
    expect(formatInputSummary({ in_0: 14, in_1: 70, in_2: 30 })).toBe('14, 70, 30');
  });

  it('stops at the first non-numeric input', () => {
    expect(formatInputSummary({ in_0: 14, in_1: 'percent', in_2: 30 })).toBe('14');
  });

  it('is empty when there is nothing numeric to show', () => {
    expect(formatInputSummary({ in_0: true })).toBe('');
  });
});

describe('findScript', () => {
  const scripts = [
    { pine_id: 'USER;a', name: 'RSI Strategy', title: 'My RSI', is_strategy: true },
    { pine_id: 'USER;b', name: 'MACD Cross', title: 'MACD', is_strategy: true },
  ];

  it('matches by pine_id, exact name, then title', () => {
    expect(findScript(scripts, 'USER;b').name).toBe('MACD Cross');
    expect(findScript(scripts, 'RSI Strategy').pine_id).toBe('USER;a');
    expect(findScript(scripts, 'My RSI').pine_id).toBe('USER;a');
  });

  it('falls back to a case-insensitive substring', () => {
    expect(findScript(scripts, 'macd').pine_id).toBe('USER;b');
    expect(findScript(scripts, 'rsi strat').pine_id).toBe('USER;a');
  });

  it('returns null when nothing matches', () => {
    expect(findScript(scripts, 'nonexistent')).toBe(null);
    expect(findScript(scripts, '')).toBe(null);
  });
});

describe('buildStrategyPayload', () => {
  const args = {
    symbol: 'BYBIT:BTCUSDT.P',
    currencyId: 'XTVCUSDT',
    resolution: '60',
    pineId: 'USER;abc',
    pineVersion: '1.0',
    inputs: { in_0: 14 },
    scriptTitle: 'My Strategy',
    inputSummary: '14',
  };

  it('produces the strategy condition the API expects', () => {
    const { payload } = buildStrategyPayload(args);
    const cond = payload.conditions[0];
    expect(cond.type).toBe('strategy');
    expect(cond.strategy_mode).toBe('strategy');
    expect(cond.series[0].study).toBe('StrategyScript@tv-scripting-101');
    expect(cond.series[0].pine_id).toBe('USER;abc');
    expect(cond.series[0].pine_version).toBe('1.0');
    expect(payload.symbol).toContain('BYBIT:BTCUSDT.P');
    expect(payload.active).toBe(true);
  });

  it('builds a default message with strategy placeholders', () => {
    const { payload } = buildStrategyPayload(args);
    expect(payload.message).toContain('{{strategy.order.action}}');
    expect(payload.message).toContain('My Strategy (14)');
  });

  it('uses a custom message and webhook when given', () => {
    const { payload } = buildStrategyPayload({
      ...args,
      message: 'custom',
      webHook: 'https://example.com/hook',
    });
    expect(payload.message).toBe('custom');
    expect(payload.web_hook).toBe('https://example.com/hook');
  });

  it('defaults notifications sensibly and allows overrides', () => {
    expect(buildStrategyPayload(args).payload.mobile_push).toBe(true);
    expect(buildStrategyPayload(args).payload.email).toBe(false);
    const custom = buildStrategyPayload({ ...args, notifications: { email: true, popup: false } });
    expect(custom.payload.email).toBe(true);
    expect(custom.payload.popup).toBe(false);
  });

  it('sets an expiration in the future', () => {
    const { payload } = buildStrategyPayload({ ...args, expirationDays: 7 });
    const days = (Date.parse(payload.expiration) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });
});

describe('parseTvSymbol', () => {
  it('splits EXCHANGE:TICKER and upper-cases both', () => {
    expect(parseTvSymbol('bybit:btcusdt.p')).toEqual({
      exchange: 'BYBIT',
      ticker: 'BTCUSDT.P',
    });
  });

  it('rejects a symbol with no exchange prefix', () => {
    expect(() => parseTvSymbol('BTCUSDT')).toThrow(/EXCHANGE:TICKER/);
  });
});
