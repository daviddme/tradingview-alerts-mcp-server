/**
 * Tool implementations. Each returns a plain object; the server wraps it as MCP
 * text content.
 *
 * Alerts are resolved by filter in one place (`resolveTargets`) so that pause,
 * resume and delete all behave identically and always report exactly which alerts
 * they acted on.
 */
import { listAlerts, listFires, pauseAlerts, resumeAlerts, deleteAlerts, createAlert, buildStrategyPayload } from './alerts.js';
import { filterAlerts, summarise } from './format.js';
import { resolveSymbol } from './symbols.js';
import {
  listSavedScripts,
  findScript,
  fetchDefaultInputs,
  applyInputOverrides,
  formatInputSummary,
} from './pine.js';

/**
 * TradingView applies create, stop and restart asynchronously: the call returns
 * immediately and the alert's `active` flag flips a second or two later. Polling for
 * the settled state means callers are never told an alert is paused when it is
 * actually starting, or vice versa.
 */
async function confirmState(auth, alertIds, expectedActive, { attempts = 4, delayMs = 1200 } = {}) {
  const wanted = alertIds.map(String);
  let observed = [];
  for (let i = 0; i < attempts; i += 1) {
    await new Promise((r) => setTimeout(r, delayMs));
    const all = await listAlerts(auth);
    observed = all.filter((a) => wanted.includes(String(a.alert_id)));
    if (observed.length && observed.every((a) => a.active === expectedActive)) {
      return { settled: true, alerts: observed };
    }
  }
  return { settled: false, alerts: observed };
}

export function createTools({ getAuth }) {
  /**
   * Turn either explicit ids or a filter into a concrete alert list.
   * Never silently matches nothing: an empty result is an error, because a no-op
   * that reports success is worse than a failure here.
   */
  async function resolveTargets({ alert_ids, symbol, name, status }) {
    const auth = getAuth();
    const all = await listAlerts(auth);

    if (alert_ids?.length) {
      const wanted = alert_ids.map(String);
      const found = all.filter((a) => wanted.includes(String(a.alert_id)));
      const missing = wanted.filter((id) => !found.some((a) => String(a.alert_id) === id));
      if (missing.length) {
        throw new Error(
          `No alert with id ${missing.join(', ')} on this account. ` +
            `Use list_alerts to see current alert_ids.`
        );
      }
      return { auth, targets: found, all };
    }

    if (!symbol && !name && !status) {
      throw new Error(
        'Specify alert_ids, or a symbol / name / status filter. Refusing to act on every alert by default.'
      );
    }

    const targets = filterAlerts(all, { symbol, name, status });
    if (!targets.length) {
      throw new Error(
        `No alerts matched (symbol=${symbol ?? '*'}, name=${name ?? '*'}, status=${status ?? '*'}). ` +
          `The account has ${all.length} alert(s).`
      );
    }
    return { auth, targets, all };
  }

  return {
    // ----------------------------------------------------------------- read
    async list_alerts({ symbol, name, status, include_details = false } = {}) {
      const auth = getAuth();
      const all = await listAlerts(auth);
      const items = filterAlerts(all, { symbol, name, status });
      return {
        total_on_account: all.length,
        active: all.filter((a) => a.active).length,
        paused: all.filter((a) => !a.active).length,
        returned: items.length,
        filters: { symbol: symbol ?? null, name: name ?? null, status: status ?? null },
        alerts: include_details ? items : summarise(items),
        note: include_details ? undefined : 'Set include_details=true for webhooks, messages, Pine ids and expiry.',
      };
    },

    async list_alert_fires({ limit = 25 } = {}) {
      const fires = await listFires(getAuth());
      return {
        total: fires.length,
        returned: Math.min(limit, fires.length),
        fires: fires.slice(0, limit),
      };
    },

    async list_saved_strategies({ strategies_only = true } = {}) {
      const scripts = await listSavedScripts(getAuth());
      const items = strategies_only ? scripts.filter((s) => s.is_strategy) : scripts;
      return {
        total_saved: scripts.length,
        strategies: scripts.filter((s) => s.is_strategy).length,
        returned: items.length,
        note: 'Only strategies (not indicators) can drive a strategy alert.',
        scripts: items,
      };
    },

    async resolve_symbol({ symbol }) {
      return resolveSymbol(symbol);
    },

    async check_auth() {
      const auth = getAuth();
      const alerts = await listAlerts(auth);
      return {
        authenticated: true,
        username: auth.username,
        alerts_on_account: alerts.length,
        active: alerts.filter((a) => a.active).length,
        paused: alerts.filter((a) => !a.active).length,
      };
    },

    // ---------------------------------------------------------------- write
    async pause_alerts(args = {}) {
      const { auth, targets } = await resolveTargets(args);
      const alreadyPaused = targets.filter((a) => !a.active).length;
      const ids = await pauseAlerts(auth, targets.map((a) => a.alert_id));
      const { settled, alerts } = await confirmState(auth, ids, false);
      return {
        action: 'paused',
        count: ids.length,
        already_paused: alreadyPaused,
        confirmed: settled,
        alerts: summarise(alerts.length ? alerts : targets),
        note: settled
          ? 'Paused alerts stay on the account and stop firing. Use resume_alerts to reactivate.'
          : 'TradingView had not applied the change yet when last checked. Re-run list_alerts to confirm.',
      };
    },

    async resume_alerts(args = {}) {
      const { auth, targets } = await resolveTargets(args);
      const alreadyActive = targets.filter((a) => a.active).length;
      const ids = await resumeAlerts(auth, targets.map((a) => a.alert_id));
      const { settled, alerts } = await confirmState(auth, ids, true);
      return {
        action: 'resumed',
        count: ids.length,
        already_active: alreadyActive,
        confirmed: settled,
        alerts: summarise(alerts.length ? alerts : targets),
        note: settled
          ? undefined
          : 'TradingView had not applied the change yet when last checked. Re-run list_alerts to confirm.',
      };
    },

    async delete_alerts(args = {}) {
      const { auth, targets, all } = await resolveTargets(args);
      const ids = await deleteAlerts(auth, targets.map((a) => a.alert_id));
      return {
        action: 'deleted',
        count: ids.length,
        deleted: summarise(targets),
        remaining_on_account: all.length - ids.length,
        note: 'Deletion is permanent. TradingView has no modify endpoint, so editing an alert means deleting and recreating it.',
      };
    },

    async create_strategy_alert({
      strategy,
      symbol,
      resolution = '15',
      inputs,
      message,
      web_hook,
      email,
      mobile_push,
      popup,
      expiration_days,
    } = {}) {
      if (!strategy) throw new Error('strategy is required (saved script name, title or pine_id).');
      if (!symbol) throw new Error('symbol is required, for example BYBIT:BTCUSDT.P');

      const auth = getAuth();

      const scripts = await listSavedScripts(auth);
      const script = findScript(scripts, strategy);
      if (!script) {
        const available = scripts.filter((s) => s.is_strategy).map((s) => s.name).slice(0, 15);
        throw new Error(
          `No saved script matches "${strategy}". Strategies saved on this account: ` +
            `${available.join(', ') || '(none)'}. Use list_saved_strategies to see them all.`
        );
      }
      if (!script.is_strategy) {
        throw new Error(
          `"${script.name}" is an ${script.kind ?? 'indicator'}, not a strategy. Strategy alerts ` +
            `require a script that calls strategy() and places orders.`
        );
      }

      const resolved = await resolveSymbol(symbol);
      const defaults = await fetchDefaultInputs(auth, script.pine_id, script.version);
      const finalInputs = applyInputOverrides(defaults, inputs);

      const body = buildStrategyPayload({
        symbol: resolved.symbol,
        currencyId: resolved.currency_id,
        resolution,
        pineId: script.pine_id,
        pineVersion: script.version,
        inputs: finalInputs,
        scriptTitle: script.title || script.name,
        inputSummary: formatInputSummary(finalInputs),
        message,
        webHook: web_hook ?? null,
        notifications: { email, mobile_push, popup },
        expirationDays: expiration_days,
      });

      const alert = await createAlert(auth, body);

      // create_alert returns active:false and TradingView activates the alert a moment
      // later. Report the settled state rather than that transient one, so callers are
      // not told an alert is paused when it is about to start running.
      const { settled, alerts } = await confirmState(auth, [alert.alert_id], true);

      return {
        action: 'created',
        alert: alerts[0] ?? alert,
        activation: settled
          ? 'confirmed active'
          : 'not yet active. TradingView activates asynchronously; re-check with list_alerts, ' +
            'or call resume_alerts to force it.',
        strategy: { name: script.name, pine_id: script.pine_id, version: script.version },
        symbol_resolved: resolved,
        inputs_applied: Object.keys(finalInputs).filter((k) => k.startsWith('in_')).length,
        inputs_overridden: inputs ? Object.keys(inputs) : [],
      };
    },
  };
}
