#!/usr/bin/env node
/**
 * Live end-to-end lifecycle test against a real TradingView account.
 *
 *   npm run smoke -- --strategy "My Strategy" --symbol BYBIT:BTCUSDT.P
 *
 * It creates ONE alert, pauses it, resumes it, then deletes it, verifying state
 * after every step. It only ever touches the alert it created, and it deletes that
 * alert even if a step fails, so it will not leave anything behind on your account.
 *
 * Existing alerts are never modified.
 */
import { loadAuth } from '../src/config.js';
import { createTools } from '../src/tools.js';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const SYMBOL = arg('symbol', 'BYBIT:BTCUSDT.P');
const RESOLUTION = arg('resolution', '60');
const STRATEGY = arg('strategy');

const auth = loadAuth();
const tools = createTools({ getAuth: () => auth });

let step = 0;
const log = (msg) => console.log(`\n[${++step}] ${msg}`);
const ok = (msg) => console.log(`    OK  ${msg}`);
const fail = (msg) => {
  throw new Error(msg);
};

let createdId = null;

try {
  log('check_auth');
  const who = await tools.check_auth();
  ok(`${who.username}: ${who.alerts_on_account} alert(s), ${who.active} active, ${who.paused} paused`);

  log('list_alerts (baseline)');
  const before = await tools.list_alerts({});
  const untouchable = before.alerts.map((a) => a.alert_id);
  ok(`${before.total_on_account} existing alert(s), which this test will not modify`);

  log('resolve_symbol');
  const sym = await tools.resolve_symbol({ symbol: SYMBOL });
  ok(`${sym.symbol} currency-id=${sym.currency_id} (${sym.description})`);

  let strategy = STRATEGY;
  if (!strategy) {
    log('list_saved_strategies (picking one)');
    const saved = await tools.list_saved_strategies({});
    if (!saved.scripts.length) fail('No strategies saved on this account.');
    strategy = saved.scripts[0].name;
    ok(`${saved.strategies} strategies saved, using "${strategy}"`);
  }

  log(`create_strategy_alert "${strategy}" on ${SYMBOL} @ ${RESOLUTION}m`);
  const created = await tools.create_strategy_alert({
    strategy,
    symbol: SYMBOL,
    resolution: RESOLUTION,
    message: 'smoke test alert, safe to ignore',
  });
  createdId = created.alert.alert_id;
  if (!createdId) fail('create returned no alert_id');
  ok(`alert_id=${createdId} status=${created.alert.status} inputs=${created.inputs_applied}`);

  log('verify it exists and is active');
  let found = (await tools.list_alerts({ include_details: true })).alerts.find(
    (a) => a.alert_id === createdId
  );
  if (!found) fail('created alert not present in list_alerts');
  if (found.status !== 'active') fail(`expected active, got ${found.status}`);
  ok(`present, status=${found.status}, symbol=${found.symbol}, pine=${found.pine_id}`);

  log('pause_alerts');
  await tools.pause_alerts({ alert_ids: [createdId] });
  found = (await tools.list_alerts({})).alerts.find((a) => a.alert_id === createdId);
  if (found?.status !== 'paused') fail(`expected paused, got ${found?.status}`);
  ok('status=paused (stop_alerts confirmed)');

  log('resume_alerts');
  await tools.resume_alerts({ alert_ids: [createdId] });
  found = (await tools.list_alerts({})).alerts.find((a) => a.alert_id === createdId);
  if (found?.status !== 'active') fail(`expected active, got ${found?.status}`);
  ok('status=active (restart_alerts confirmed)');

  log('delete_alerts');
  await tools.delete_alerts({ alert_ids: [createdId] });
  const after = await tools.list_alerts({});
  if (after.alerts.some((a) => a.alert_id === createdId)) fail('alert still present after delete');
  createdId = null;
  ok('deleted and gone from list_alerts');

  log('verify existing alerts untouched');
  const stillThere = untouchable.every((id) => after.alerts.some((a) => a.alert_id === id));
  if (!stillThere) fail('a pre-existing alert went missing');
  ok(`all ${untouchable.length} pre-existing alert(s) intact, account back to ${after.total_on_account}`);

  console.log('\nAll six lifecycle operations verified against the live API.');
} catch (err) {
  console.error(`\nFAILED: ${err.message}`);
  process.exitCode = 1;
} finally {
  if (createdId) {
    console.error(`\nCleaning up test alert ${createdId}...`);
    try {
      await tools.delete_alerts({ alert_ids: [createdId] });
      console.error('Cleaned up.');
    } catch (e) {
      console.error(`COULD NOT CLEAN UP alert ${createdId}: ${e.message}. Delete it manually.`);
    }
  }
}
