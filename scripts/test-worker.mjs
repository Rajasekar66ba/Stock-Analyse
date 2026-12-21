import worker, { normalizePlan, evaluatePlan, indiaClock, isIndiaMonitoringWindow, nextKiteExpiryTtl } from '../cloudflare/stock-analyse-push-worker.js';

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

// ---- Zerodha Kite Connect (READ-ONLY) ----
const realFetch = globalThis.fetch, kiteCalls = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.kite.trade')) return realFetch(url, opts);
  kiteCalls.push({ u, opts });
  if (u.endsWith('/session/token') && opts.method === 'POST') return new Response(JSON.stringify({ status: 'success', data: { access_token: 'ACC123', user_id: 'AB1234' } }), { status: 200 });
  if (u.endsWith('/portfolio/holdings')) return new Response(JSON.stringify({ status: 'success', data: [
    { tradingsymbol: 'TCS', exchange: 'NSE', isin: 'INE467B01029', quantity: 3, t1_quantity: 1, average_price: 3500.5, last_price: 3600 },
    { tradingsymbol: 'ZERO', exchange: 'NSE', quantity: 0, t1_quantity: 0, average_price: 10, last_price: 10 }] }), { status: 200 });
  if (u.endsWith('/user/margins')) return new Response(JSON.stringify({ status: 'success', data: { equity: { net: 12345.6, available: { cash: 10000, live_balance: 11000 } } } }), { status: 200 });
  if (u.includes('/session/token?') && opts.method === 'DELETE') return new Response('{}', { status: 200 });
  return new Response('{}', { status: 404 });
};
const kenv = { ...env, KITE_API_KEY: 'key123', KITE_API_SECRET: 'secret456' };
const callK = (path, body, method = 'POST') => worker.fetch(new Request(`https://worker.test${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) }), kenv);
response = await call('/kite/login-url', { token }); data = await response.json();
if (response.status !== 501) fail('Zerodha routes must report NOT_CONFIGURED when secrets are missing');
response = await call('/register', { token });
response = await callK('/kite/login-url', { token }); data = await response.json();
if (!response.ok || !data.url.includes('api_key=key123') || !data.url.includes('redirect_params')) fail('Kite login URL is wrong');
const state = decodeURIComponent(data.url.split('redirect_params=')[1]).replace('state=', '');
response = await callK('/kite/holdings', { token }); data = await response.json();
if (response.status !== 401 || data.code !== 'NOT_CONNECTED') fail('holdings must require a connected session');
response = await callK('/kite/callback?request_token=REQ1&status=success&state=bad', null, 'GET');
if (!(await response.text()).includes('expired')) fail('callback accepted an unknown state');
response = await callK(`/kite/callback?request_token=REQ1&status=success&state=${state}`, null, 'GET');
if (!(await response.text()).includes('connected')) fail('Kite callback did not connect');
const exch = kiteCalls.find(c => c.u.endsWith('/session/token') && c.opts.method === 'POST');
const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(x => x.toString(16).padStart(2, '0')).join('');
if (!exch || !String(exch.opts.body).includes('checksum=' + await sha('key123REQ1secret456'))) fail('Kite checksum is wrong');
response = await callK(`/kite/callback?request_token=REQ1&status=success&state=${state}`, null, 'GET');
if (!(await response.text()).includes('expired')) fail('login state was reusable');
response = await callK('/kite/holdings', { token }); data = await response.json();
if (!response.ok || data.holdings.length !== 1 || data.holdings[0].qty !== 4 || data.holdings[0].avg !== 3500.5) fail('holdings mapping failed');
const hc = kiteCalls.find(c => c.u.endsWith('/portfolio/holdings'));
if (hc.opts.headers.authorization !== 'token key123:ACC123' || hc.opts.headers['X-Kite-Version'] !== '3') fail('holdings request headers wrong');
response = await callK('/kite/funds', { token }); data = await response.json();
if (!response.ok || data.equity.net !== 12345.6 || data.equity.cash !== 10000) fail('funds mapping failed');
response = await callK('/orders', { token }); if (response.status !== 404) fail('an order route must not exist');
response = await callK('/kite/orders', { token }); if (response.status !== 404) fail('a Kite order route must not exist');
response = await callK('/kite/disconnect', { token }); data = await response.json();
if (!data.disconnected) fail('disconnect failed');
response = await callK('/kite/holdings', { token }); data = await response.json();
if (response.status !== 401) fail('holdings still readable after disconnect');
globalThis.fetch = realFetch;
const ttl = nextKiteExpiryTtl(Date.UTC(2026, 11, 16, 4, 0, 0)); // 09:30 IST -> next 06:00 IST is ~20.5h away
if (ttl < 20 * 3600 || ttl > 21 * 3600) fail('Kite token expiry TTL wrong: ' + ttl);

console.log('Worker tests passed: validation gate, price transitions, India market-hours guard, FCM registration, plan sync/status/clear routes, own-holding exit alerts, BSE symbols, user test push, read-only Zerodha (no order route).');
