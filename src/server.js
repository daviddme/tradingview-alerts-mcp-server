#!/usr/bin/env node
/**
 * tradingview-alerts-mcp-server
 *
 * Create, list, pause, resume and delete TradingView strategy alerts from Claude,
 * Cursor or any MCP client.
 *
 *   claude mcp add tradingview-alerts -s user -- node /ABS/PATH/src/server.js
 *
 * Authentication is a logged-in TradingView browser session (four cookies), supplied
 * via environment variables or a local, gitignored auth.json. See README.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { loadAuth } from './config.js';
import { createTools } from './tools.js';

// Credentials are read lazily so the server still starts (and can report a clear
// error through a tool call) when they are missing or stale.
let cachedAuth = null;
function getAuth() {
  if (!cachedAuth) cachedAuth = loadAuth();
  return cachedAuth;
}

const tools = createTools({ getAuth });
const server = new McpServer({ name: 'tradingview-alerts', version: '1.0.0' });

function wrap(fn) {
  return async (args) => {
    try {
      const out = await fn(args || {});
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err?.message ?? String(err)}` }],
        isError: true,
      };
    }
  };
}

const TARGETS = {
  alert_ids: z
    .array(z.union([z.number(), z.string()]))
    .optional()
    .describe('Explicit alert ids from list_alerts. Most precise way to target alerts.'),
  symbol: z
    .string()
    .optional()
    .describe('Match alerts whose symbol contains this, e.g. "BTCUSDT" or "BYBIT:".'),
  name: z.string().optional().describe('Match alerts whose title or message contains this text.'),
  status: z
    .enum(['active', 'paused'])
    .optional()
    .describe('Restrict to alerts currently active or paused.'),
};

server.tool(
  'list_alerts',
  'List TradingView alerts on the authenticated account, with their status (active or ' +
    'paused), symbol, timeframe and alert_id. Start here: every other tool targets alerts ' +
    'by the alert_id this returns. Supports filtering by symbol, name or status.',
  {
    symbol: z.string().optional().describe('Filter by symbol substring, e.g. "BTCUSDT".'),
    name: z.string().optional().describe('Filter by title or message substring.'),
    status: z.enum(['active', 'paused']).optional(),
    include_details: z
      .boolean()
      .optional()
      .describe('Include webhook URL, message template, Pine id and expiry. Default false.'),
  },
  wrap(tools.list_alerts)
);

server.tool(
  'create_strategy_alert',
  'Create a new TradingView alert from one of your saved Pine strategies. Resolves the ' +
    'symbol and its currency-id automatically, and reads the strategy\'s own default input ' +
    'values so the alert actually fires. Optionally set a webhook URL to forward signals to ' +
    'your own trading bot or endpoint.',
  {
    strategy: z
      .string()
      .describe('Saved strategy name, title or pine_id. See list_saved_strategies.'),
    symbol: z.string().describe('EXCHANGE:TICKER, e.g. "BYBIT:BTCUSDT.P" or "BINANCE:ETHUSDT".'),
    resolution: z
      .string()
      .optional()
      .describe('Timeframe in minutes, or "D"/"W". Default "15".'),
    inputs: z
      .record(z.string(), z.any())
      .optional()
      .describe('Override strategy inputs, e.g. {"in_0": 21}. Defaults come from the script.'),
    message: z
      .string()
      .optional()
      .describe('Alert message. Supports {{strategy.order.action}}, {{ticker}} etc.'),
    web_hook: z.string().optional().describe('Webhook URL to POST the alert message to.'),
    email: z.boolean().optional().describe('Send email on fire. Default false.'),
    mobile_push: z.boolean().optional().describe('Send push notification. Default true.'),
    popup: z.boolean().optional().describe('Show popup in TradingView. Default true.'),
    expiration_days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .optional()
      .describe('Days until the alert expires. Default 31.'),
  },
  wrap(tools.create_strategy_alert)
);

server.tool(
  'pause_alerts',
  'Pause (stop) one or more TradingView alerts. Paused alerts stay on your account but ' +
    'stop firing, and can be reactivated with resume_alerts. Target by alert_ids, or by ' +
    'symbol / name / status filter.',
  TARGETS,
  wrap(tools.pause_alerts)
);

server.tool(
  'resume_alerts',
  'Resume (restart) previously paused TradingView alerts so they fire again. Target by ' +
    'alert_ids, or by symbol / name / status filter.',
  TARGETS,
  wrap(tools.resume_alerts)
);

server.tool(
  'delete_alerts',
  'Permanently delete TradingView alerts. This cannot be undone. TradingView has no ' +
    'edit endpoint, so changing an alert means deleting it and creating a replacement. ' +
    'To stop an alert temporarily, use pause_alerts instead.',
  TARGETS,
  wrap(tools.delete_alerts)
);

server.tool(
  'list_saved_strategies',
  'List the Pine scripts saved on your TradingView account, flagging which are strategies. ' +
    'Only strategies can drive a strategy alert. Use this to find the exact name to pass to ' +
    'create_strategy_alert.',
  {
    strategies_only: z
      .boolean()
      .optional()
      .describe('Exclude indicators and libraries. Default true.'),
  },
  wrap(tools.list_saved_strategies)
);

server.tool(
  'list_alert_fires',
  'Show the firing history for your alerts: what triggered, and when.',
  { limit: z.number().int().min(1).max(200).optional().describe('Default 25.') },
  wrap(tools.list_alert_fires)
);

server.tool(
  'resolve_symbol',
  'Resolve an EXCHANGE:TICKER into TradingView\'s canonical symbol plus its currency-id, ' +
    'which alerts require. Useful for checking a symbol exists before creating an alert.',
  { symbol: z.string().describe('e.g. "BYBIT:BTCUSDT.P"') },
  wrap(tools.resolve_symbol)
);

server.tool(
  'check_auth',
  'Verify the TradingView session is valid and report the account and alert counts. ' +
    'Run this first if anything returns an authorization error.',
  {},
  wrap(tools.check_auth)
);

const transport = new StdioServerTransport();
await server.connect(transport);
