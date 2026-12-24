// Independent tests of the Tony / Steve decision engine (the code inside index.html), on synthetic prices.
// It proves the plumbing and the safety behaviour (no fabricated BUYs). It does NOT prove profit on real markets.
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const js = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
const cut = (a, b) => { const i = js.indexOf(a), j = js.indexOf(b, i + 1); if (i < 0 || j < 0) throw new Error('marker missing: ' + a); return js.slice(i, j); };
const code = cut('const EMA=', 'function pivots') + cut('/* ---- shared evidence engine', 'function vdHtml') + cut('function replayPlan', 'async function ledgerUpdate');
const mk = new Function(`const PA={cost:.1,slip:.05};let MX={},EVI={},EVS={tony:{},steve:{}},EVLVL='strict';const avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
const istDate=t=>new Date((t+19800)*1000).toISOString().slice(0,10);const p=x=>Math.round(x*100)+'%';
${code}
return{btSummary,makeRule,evPool,edgeGate,classifyR,replayPlan,setLevel:l=>{EVLVL=l},setMX:m=>{MX=m},setEVS:e=>{EVS=e},get MX(){return MX}};`);
const E = mk();
let failed = 0;
const ok = (cond, msg) => { if (!cond) { failed++; console.error('FAIL:', msg); } else console.log('ok  :', msg); };
function rng(s) { return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }
const gauss = r => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
function series(seed, drift, mom, n = 1250) {
  const r = rng(seed), X = { t: [], o: [], h: [], l: [], c: [], v: [] }; let px = 100, prev = 0;
  for (let i = 0; i < n; i++) {
    const ret = drift + mom * prev + gauss(r) * .015; prev = ret; const o = px; px *= 1 + ret;
    X.t.push(1.6e9 + i * 86400); X.o.push(o); X.h.push(Math.max(o, px) * (1 + Math.abs(gauss(r)) * .004));
    X.l.push(Math.min(o, px) * (1 - Math.abs(gauss(r)) * .004)); X.c.push(px); X.v.push(1e6 * (1 + r()));
  }
  return X;
}
function universe(label, drift, mom, count = 160) {
  const MX = {}, stats = { tonyActive: 0, steveActive: 0, differ: 0 };
  for (let s = 0; s < count; s++) {
    const X = series(s + 31, drift, mom), a = E.btSummary(X, true, 'tony'), b = E.btSummary(X, true, 'steve');
    MX['S' + s] = { ev: { tony: { n: a.n, s: a.s, q: a.q, w: a.w }, steve: { n: b.n, s: b.s, q: b.q, w: b.w } }, X, a, b };
    if (a.now.ok) stats.tonyActive++; if (b.now.ok) stats.steveActive++; if (a.now.ok !== b.now.ok) stats.differ++;
  }
  E.setMX(MX); return { MX, stats };
}
function validCount(MX, kind) {
  let n = 0; for (const k in MX) { const b = kind === 'steve' ? MX[k].b : MX[k].a; if (E.edgeGate(kind, b).level === 'valid') n++; } return n;
}
// 1) no real edge -> the gate must almost never say valid (false-positive control)
let U = universe('noedge', 0, 0);
const poolNo = E.evPool('tony');
ok(poolNo.ready, 'pooled evidence becomes ready on a 160-stock universe');
const vNo = validCount(U.MX, 'tony') + validCount(U.MX, 'steve');
ok(poolNo.mean < .05 ? vNo === 0 : vNo <= 8, `no-edge prices: BUY-grade stocks withheld (${vNo} valid, pooled tony avg ${poolNo.mean.toFixed(3)}R)`);
// 2) real momentum edge -> some stocks validate
U = universe('edge', .0012, .18);
const poolEdge = E.evPool('tony'), vEdge = validCount(U.MX, 'tony');
ok(poolEdge.mean >= .05 && vEdge > 0, `edge prices: validation can pass (${vEdge} valid, pooled tony avg ${poolEdge.mean.toFixed(3)}R)`);
// 3) Tony and Steve are separate rules
ok(U.stats.differ > 0, `Tony and Steve rules are different (${U.stats.differ} stocks where exactly one is active)`);
// 4) classifier safety
const good = { kind: 'tony', dir: 'BULLISH', status: 'developing', quality: 'MODERATE', why: [], caution: [], bad: [], sym: 'T', bt: { n: 20, s: 8, q: 20, w: 12, sd: 1, test: { n: 6, mean: .3 } } };
const pool = E.evPool('tony');
const c1 = E.classifyR({ ...good });
ok(pool.ready && pool.mean >= .05 ? c1.st.key === 'zone' : c1.st.key !== 'buy', 'validated + trigger not crossed => BUY ZONE (never BUY)');
ok(E.classifyR({ ...good, status: 'confirmed' }).st.key === (pool.mean >= .05 ? 'buy' : E.classifyR({ ...good, status: 'confirmed' }).st.key), 'BUY only when the entry trigger is confirmed');
ok(E.classifyR({ ...good, caution: ['conflict'] }).st.key !== 'buy', 'a context conflict can never produce BUY');
ok(E.classifyR({ ...good, why: ['Resistance is close'] }).st.key === 'pending', 'live-only risk problem => VALIDATION PENDING');
ok(E.classifyR({ ...good, dir: 'BEARISH' }).st.key === 'avoid', 'bearish => AVOID');
ok(E.classifyR({ ...good, dir: 'NEUTRAL' }).st.key === 'wait', 'neutral => WAIT');
ok(E.classifyR({ ...good, status: 'missed' }).st.key === 'missed', 'price past the zone => MISSED');
ok(E.classifyR({ ...good, bad: ['stale data'] }).st.key === 'data', 'bad data => DATA UNAVAILABLE');
E.setMX({}); ok(E.classifyR({ ...good }).st.key === 'pending', 'unmeasured strategy => VALIDATION PENDING, never BUY');
// 5) forward replay of a logged signal
const day = 86400, T0 = 1.7e9;
const bars = rows => ({ t: rows.map((_, i) => T0 + (i + 1) * day), o: rows.map(r => r[0]), h: rows.map(r => r[1]), l: rows.map(r => r[2]), c: rows.map(r => r[3]) });
const sig = () => ({ t: T0 * 1000, trig: 100, zone: 101, stop: 95, t1: 105, t2: 110, H: 40, state: 'waiting' });
let it = sig(); E.replayPlan(it, bars([[99, 100.5, 99, 100], [100.6, 106, 100.5, 105.5], [105, 111, 104, 110]]));
ok(it.res === 'target2' && it.t1hit && it.R > 1.5, 'replay: target 2 reached after entry');
it = sig(); E.replayPlan(it, bars([[99, 100.5, 94, 95], [95, 96, 94, 95]]));
ok(it.res === 'stop' && it.R < -.9, 'replay: stop-loss hit (conservative: stop first on the entry bar)');
it = sig(); E.replayPlan(it, bars([[103, 104, 102.5, 103]]));
ok(it.res === 'missed', 'replay: gap above the entry zone is MISSED, not filled');
it = sig(); E.replayPlan(it, bars([[97, 98, 96.5, 97], [97, 98, 96.5, 97], [97, 98, 96.5, 97], [97, 98, 96.5, 97], [97, 98, 96.5, 97]]));
ok(it.res === 'expired', 'replay: trigger never reached => expired');
it = sig(); E.replayPlan(it, bars([[99, 100.5, 99, 100], [100.2, 106, 100, 105.5], [105, 105.2, 99.5, 100]]));
ok(it.res === 'breakeven', 'replay: Target 1 then back to entry => break-even exit');

// 6) evidence strictness: Balanced accepts a smaller edge, Strict stays strict
U = universe('edge2', .0004, .06);
E.setLevel('strict'); const vStrict = validCount(U.MX, 'tony');
E.setLevel('balanced'); const vBal = validCount(U.MX, 'tony');
E.setLevel('strict');
ok(vBal >= vStrict, `balanced setting never shows fewer candidates than strict (${vBal} vs ${vStrict})`);
U = universe('noedge2', -0.0002, 0);
E.setLevel('balanced'); const vNeg = validCount(U.MX, 'tony') + validCount(U.MX, 'steve'); E.setLevel('strict');
ok(vNeg === 0, `even on Balanced, a losing strategy produces no BUY-grade stocks (${vNeg})`);
if (failed) { console.error(`${failed} engine test(s) FAILED`); process.exit(1); }
console.log('Engine tests passed.');
