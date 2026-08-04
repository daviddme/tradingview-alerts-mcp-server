/**
 * Symbol resolution.
 *
 * A strategy alert needs both the full TradingView symbol and its `currency-id`
 * (for example `XTVCUSDT`). The currency-id is not guessable: it is derived from the
 * `currency-logoid` returned by TradingView's own symbol search, so it is always
 * looked up rather than assumed.
 */
import { SYMBOL_SEARCH } from './http.js';
import { config } from './config.js';

export function parseTvSymbol(symbol) {
  const raw = String(symbol ?? '').trim();
  const i = raw.indexOf(':');
  if (i === -1) {
    throw new Error(
      `Symbol must be EXCHANGE:TICKER, for example BYBIT:BTCUSDT.P or BINANCE:ETHUSDT. Got: "${symbol}"`
    );
  }
  return { exchange: raw.slice(0, i).toUpperCase(), ticker: raw.slice(i + 1).toUpperCase() };
}

function currencyIdFromHit(hit) {
  const logoid = hit['currency-logoid'] || hit.currency_logoid;
  if (!logoid) {
    throw new Error(
      `TradingView returned no currency-logoid for ${hit.symbol}, so its currency-id ` +
        `cannot be resolved. This usually means the symbol is not a crypto pair.`
    );
  }
  return logoid.replace(/^crypto\//, '');
}

const fullSymbol = (hit) =>
  `${(hit.prefix || hit.source_id || '').toUpperCase()}:${(hit.symbol || '').toUpperCase()}`;

function pickHit(items, exchange, ticker) {
  const want = `${exchange}:${ticker}`;
  return (
    items.find((h) => fullSymbol(h) === want) ??
    items.find(
      (h) =>
        (h.symbol || '').toUpperCase() === ticker &&
        (h.prefix || h.source_id || '').toUpperCase() === exchange
    )
  );
}

/** Perpetual swaps live under a different search_type than spot pairs. */
const inferSearchType = (ticker) => (ticker.endsWith('.P') ? 'crypto_swap' : 'crypto');

async function search({ exchange, text, searchType }) {
  const params = new URLSearchParams({ text, exchange, search_type: searchType, start: '0' });
  const res = await fetch(`${SYMBOL_SEARCH}?${params}`, {
    headers: { Origin: 'https://www.tradingview.com' },
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  });
  if (!res.ok) throw new Error(`Symbol search failed (HTTP ${res.status}) for "${text}"`);
  const data = await res.json();
  return Array.isArray(data) ? data : (data.symbols ?? []);
}

export async function resolveSymbol(symbol) {
  const { exchange, ticker } = parseTvSymbol(symbol);
  const searchType = inferSearchType(ticker);

  // Perps are indexed without the .P suffix, so try the bare ticker first.
  let items = await search({ exchange, text: ticker.replace(/\.P$/i, ''), searchType });
  let hit = pickHit(items, exchange, ticker);

  if (!hit && ticker.endsWith('.P')) {
    items = await search({ exchange, text: ticker, searchType });
    hit = pickHit(items, exchange, ticker);
  }

  if (!hit) {
    throw new Error(
      `Symbol not found on TradingView: ${exchange}:${ticker}. Check the exchange prefix ` +
        `and note that perpetuals usually end in ".P", for example BYBIT:BTCUSDT.P.`
    );
  }

  return {
    symbol: fullSymbol(hit),
    currency_id: currencyIdFromHit(hit),
    currency_code: hit.currency_code ?? null,
    type: hit.type ?? null,
    description: String(hit.description ?? '').replace(/<\/?[^>]+>/g, ''),
  };
}
