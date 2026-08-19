/**
 * The six alert lifecycle operations.
 *
 * Endpoint names were confirmed empirically against the live API, which answers
 * `unauthorized` for endpoints that exist and `no_such_endpoint` for ones that do
 * not:
 *
 *   list_alerts     list
 *   create_alert    add
 *   stop_alerts     pause      (plural, takes alert_ids[])
 *   restart_alerts  resume     (plural, takes alert_ids[])
 *   delete_alerts   delete     (plural, takes alert_ids[])
 *   list_fires      firing history (POST-only with body {"payload":{}}; the GET
 *                   path answers no_such_endpoint)
 *
 * There is no modify/edit endpoint. Changing an alert means deleting it and
 * creating a replacement.
 */
import { postAlerts, getAlerts } from './http.js';
import { config } from './config.js';
import { normalizeAlert, buildSymbolToken } from './format.js';

export async function listAlerts(auth) {
  const raw = await getAlerts(auth, 'list_alerts');
  return (raw ?? []).map(normalizeAlert);
}

export async function listFires(auth) {
  const raw = await postAlerts(auth, 'list_fires', { payload: {} });
  return raw ?? [];
}

function toIds(alertIds) {
  const ids = (Array.isArray(alertIds) ? alertIds : [alertIds])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id));
  if (!ids.length) throw new Error('No valid alert_ids supplied.');
  return ids;
}

/** Pause. The alert stays on the account with active=false. */
export async function pauseAlerts(auth, alertIds) {
  const ids = toIds(alertIds);
  await postAlerts(auth, 'stop_alerts', { payload: { alert_ids: ids } });
  return ids;
}

/** Resume a paused alert. */
export async function resumeAlerts(auth, alertIds) {
  const ids = toIds(alertIds);
  await postAlerts(auth, 'restart_alerts', { payload: { alert_ids: ids } });
  return ids;
}

/** Delete permanently. There is no undo and no trash. */
export async function deleteAlerts(auth, alertIds) {
  const ids = toIds(alertIds);
  await postAlerts(auth, 'delete_alerts', { payload: { alert_ids: ids } });
  return ids;
}

/**
 * Build the create_alert body for a Pine strategy alert.
 *
 * `inputs` must be the positional `in_0`, `in_1`… map that the Pine translate
 * endpoint produces. Passing the wrong shape produces an alert that silently never
 * fires, so it is built from the script's own defaults rather than guessed.
 */
export function buildStrategyPayload({
  symbol,
  currencyId,
  resolution,
  pineId,
  pineVersion,
  inputs,
  scriptTitle,
  inputSummary,
  message,
  webHook = null,
  notifications = {},
  expirationDays = config.defaultExpirationDays,
}) {
  const expiration = new Date(Date.now() + expirationDays * 86_400_000).toISOString();

  const label = inputSummary ? `${scriptTitle} (${inputSummary})` : scriptTitle;
  const defaultMessage =
    `${label}: order {{strategy.order.action}} @ {{strategy.order.contracts}} ` +
    `filled on {{ticker}}. New strategy position is {{strategy.position_size}}`;

  return {
    payload: {
      conditions: [
        {
          type: 'strategy',
          strategy_mode: 'strategy',
          series: [
            {
              type: 'study',
              study: 'StrategyScript@tv-scripting-101',
              inputs,
              pine_id: pineId,
              pine_version: String(pineVersion),
            },
          ],
          resolution: String(resolution),
        },
      ],
      symbol: buildSymbolToken(symbol, currencyId),
      resolution: String(resolution),
      message: message || defaultMessage,
      sound_file: 'alert/fired',
      sound_duration: 0,
      popup: notifications.popup ?? true,
      auto_deactivate: false,
      email: notifications.email ?? false,
      sms_over_email: false,
      mobile_push: notifications.mobile_push ?? true,
      web_hook: webHook,
      name: null,
      expiration,
      active: true,
      ignore_warnings: true,
    },
  };
}

export async function createAlert(auth, body) {
  const raw = await postAlerts(auth, 'create_alert', body);
  return normalizeAlert(raw);
}
