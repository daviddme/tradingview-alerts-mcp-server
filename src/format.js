/**
 * Normalisation of raw alert objects.
 *
 * A raw alert is large and awkward: `symbol` is a JSON document embedded in a string
 * behind an `=` prefix, the Pine details are buried several levels down, and the
 * whole object carries presentation data an agent has no use for. Returning them raw
 * would waste an enormous amount of context, so everything is flattened here.
 */

/** `={"symbol":"BYBIT:RUNEUSDT.P",...}` -> { symbol, currencyId, session } */
export function parseSymbolToken(token) {
  if (typeof token !== 'string') return { symbol: null };
  const json = token.startsWith('=') ? token.slice(1) : token;
  try {
    const parsed = JSON.parse(json);
    return {
      symbol: parsed.symbol ?? null,
      currencyId: parsed['currency-id'] ?? null,
      session: parsed.session ?? null,
    };
  } catch {
    return { symbol: token };
  }
}

export function buildSymbolToken(symbol, currencyId = 'XTVCUSDT', session = 'regular') {
  return `={"currency-id":"${currencyId}","session":"${session}","symbol":"${symbol}"}`;
}

/** Human-readable title, which lives in presentation data rather than a real field. */
export function alertTitle(alert) {
  const studies = alert?.presentation_data?.studies;
  const described = studies && Object.values(studies)[0]?.description;
  return described || alert?.name || null;
}

export function normalizeAlert(alert) {
  const { symbol, currencyId } = parseSymbolToken(alert?.symbol);
  const series = alert?.condition?.series?.[0] ?? alert?.conditions?.[0]?.series?.[0];

  return {
    alert_id: alert?.alert_id ?? null,
    title: alertTitle(alert),
    // `active` is the pause/resume state: false means paused.
    active: Boolean(alert?.active),
    status: alert?.active ? 'active' : 'paused',
    symbol,
    currency_id: currencyId,
    resolution: alert?.resolution ?? null,
    type: alert?.type ?? null,
    pine_id: series?.pine_id ?? null,
    pine_version: series?.pine_version ?? null,
    message: alert?.message ?? null,
    web_hook: alert?.web_hook ?? null,
    notifications: {
      popup: Boolean(alert?.popup),
      email: Boolean(alert?.email),
      mobile_push: Boolean(alert?.mobile_push),
      sms_over_email: Boolean(alert?.sms_over_email),
    },
    expiration: alert?.expiration ?? null,
    auto_deactivate: Boolean(alert?.auto_deactivate),
    create_time: alert?.create_time ?? null,
    last_fire_time: alert?.last_fire_time ?? null,
    // Explains why an alert stopped on its own, e.g. "pro_plan_expired".
    last_stop_reason: alert?.last_stop_reason ?? null,
    last_error: alert?.last_error ?? null,
  };
}

/**
 * Filter alerts client-side. The API has no search, so every filter runs over the
 * full list that list_alerts returns.
 */
export function filterAlerts(alerts, { alert_id, symbol, name, status } = {}) {
  return alerts.filter((a) => {
    if (alert_id != null && String(a.alert_id) !== String(alert_id)) return false;
    if (symbol && !String(a.symbol ?? '').toUpperCase().includes(symbol.toUpperCase())) {
      return false;
    }
    if (status === 'active' && !a.active) return false;
    if (status === 'paused' && a.active) return false;
    if (name) {
      const haystack = `${a.title ?? ''} ${a.message ?? ''}`.toLowerCase();
      if (!haystack.includes(name.toLowerCase())) return false;
    }
    return true;
  });
}

/** Compact one-line summaries, used where a full object per alert is overkill. */
export function summarise(alerts) {
  return alerts.map((a) => ({
    alert_id: a.alert_id,
    title: a.title,
    symbol: a.symbol,
    resolution: a.resolution,
    status: a.status,
  }));
}
