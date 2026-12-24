import worker, { normalizePlan, evaluatePlan, indiaClock, isIndiaMonitoringWindow } from '../cloudflare/stock-analyse-push-worker.js';

const fail = message => { throw new Error(`WORKER TEST FAILED: ${message}`); };
class MemoryKV {
  constructor() { this.map = new Map(); }
  async get(key, type) {
    const value = this.map.get(key);
    if (value === undefined) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }
  async put(key, value) { this.map.set(key, String(value)); }
  async delete(key) { this.map.delete(key); }
  async list({ prefix = '', limit = 100 } = {}) {
    return { keys: [...this.map.keys()].filter(k => k.startsWith(prefix)).slice(0, limit).map(name => ({ name })) };
  }
}

const marketTestTime = Date.UTC(2026, 11, 16, 4, 0, 0); // weekday, 09:30 IST
const now = Date.now();
const planInput = {
  symbol: 'RELIANCE', agent: 'Tony', mode: 'swing', side: 'long',
  direction: 'BULLISH', classification: 'BULLISH', validated: true,
  quality: 'STRONG', trigger: 100, zone: 101, stop: 98,
  target1: 102, target2: 104, target3: 106,
  generatedAt: now, candleAt: now - 60_000
};
const plan = normalizePlan(planInput, now);
if (!plan) fail('valid bullish plan was rejected');
if (normalizePlan({ ...planInput, direction: 'BEARISH', classification: 'BEARISH' }, now)) {
  fail('unvalidated bearish/short plan was accepted');
}
const triggered = evaluatePlan(plan, { price: 100.5, quoteAt: now }, now);
if (triggered.event !== 'TRIGGER' || triggered.plan.state !== 'triggered') fail('entry trigger state failed');
const target1 = evaluatePlan(triggered.plan, { price: 102.1, quoteAt: now + 60_000 }, now + 60_000);
if (target1.event !== 'TARGET1' || !target1.plan.target1Hit) fail('Target 1 transition failed');
const breakEven = evaluatePlan(target1.plan, { price: 99.9, quoteAt: now + 120_000 }, now + 120_000);
if (breakEven.event !== 'BREAKEVEN_STOP' || breakEven.plan.state !== 'closed') fail('break-even stop transition failed');
if (!isIndiaMonitoringWindow(marketTestTime) || indiaClock(marketTestTime).minuteOfDay !== 570) fail('India market clock guard failed');

const env = { DEVICE_TOKENS: new MemoryKV(), HEALTH: new MemoryKV() };
const token = 'fcm-test-token-'.padEnd(48, 'x');
const call = (path, body, method = 'POST') => worker.fetch(new Request(`https://worker.test${path}`, {
  method,
  headers: { 'content-type': 'application/json' },
  body: method === 'GET' ? undefined : JSON.stringify(body)
}), env);

let response = await call('/health', null, 'GET');
let data = await response.json();
if (!data.ok || !data.backgroundMonitorSupported || data.tradingSignalsEnabled !== false) fail('/health response flags incorrect');
response = await call('/register', { token }); data = await response.json();
if (!response.ok || !data.registered) fail('/register route failed');
response = await call('/sync-plans', { token, plans: [planInput] }); data = await response.json();
if (!response.ok || data.synced !== 1 || data.active !== 1) fail('/sync-plans route failed');
response = await call('/monitor-status', { token }); data = await response.json();
if (!response.ok || data.active !== 1) fail('/monitor-status did not report the active plan');
response = await call('/clear-plans', { token }); data = await response.json();
if (!response.ok || !data.cleared) fail('/clear-plans route failed');
response = await call('/monitor-status', { token }); data = await response.json();
if (!response.ok || data.active !== 0) fail('/clear-plans did not clear stored plans');


// ---- holding (own position) exit alerts ----
const holdInput = { kind: 'holding', symbol: 'TCS', entry: 100, qty: 10, stop: 92, target1: 107.5, target2: 115, target3: 122.5 };
const hold = normalizePlan(holdInput, now);
if (!hold || hold.agent !== 'You' || hold.state !== 'triggered') fail('holding plan was rejected or not armed');
if (normalizePlan({ ...holdInput, stop: 0 }, now) || normalizePlan({ ...holdInput, target1: 99 }, now)) fail('invalid holding plan was accepted');
const holdStop = evaluatePlan(hold, { price: 91.5, quoteAt: now }, now);
if (holdStop.event !== 'STOP' || holdStop.plan.state !== 'closed') fail('holding stop alert failed');
const holdT1 = evaluatePlan(hold, { price: 107.6, quoteAt: now }, now);
if (holdT1.event !== 'TARGET1' || !holdT1.plan.target1Hit) fail('holding Target 1 alert failed');
const holdBE = evaluatePlan(holdT1.plan, { price: 99.9, quoteAt: now + 1 }, now + 1);
if (holdBE.event !== 'BREAKEVEN_STOP') fail('holding break-even exit alert failed');
response = await call('/sync-plans', { token, plans: [holdInput], replaceHoldings: true }); data = await response.json();
if (!response.ok || data.synced !== 1) fail('holding plan sync failed');
response = await call('/sync-plans', { token, plans: [], replaceHoldings: true }); data = await response.json();
if (!response.ok || data.active !== 0) fail('replaceHoldings did not remove a sold holding');


// ---- BSE symbols ----
if (!normalizePlan({ ...holdInput, symbol: 'BO:500325' }, now)) fail('BSE (BO:) symbol was rejected');
if (normalizePlan({ ...holdInput, symbol: 'BO:bad symbol!' }, now)) fail('invalid BSE symbol accepted');

// ---- user-level test notification route ----
response = await call('/test-me', { token: 'x'.repeat(40) }); data = await response.json();
if (response.status !== 401) fail('/test-me must reject an unregistered token');

// Zerodha was removed from this project: make sure no such routes exist.
for (const path of ['/kite/login-url', '/kite/holdings', '/orders']) { response = await call(path, { token }); if (response.status !== 404) fail('unexpected route ' + path); }

console.log('Worker tests passed: validation gate, price transitions, India market-hours guard, FCM registration, plan sync/status/clear routes, own-holding exit alerts, BSE symbols, user test push, no broker or order routes.');
