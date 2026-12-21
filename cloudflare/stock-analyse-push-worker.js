/**
 * Stock Analyse Push + Background Price-Level Monitor
 *
 * IMPORTANT DESIGN BOUNDARIES
 * - The Android app performs the NSE universe scan and submits only validated plans.
 * - This Worker monitors those submitted plans; it does NOT independently scan all NSE shares.
 * - Only long-side plans backed by the app's existing historical validation are accepted.
 * - Prices are sampled from Yahoo Finance chart endpoints (unofficial; may be delayed/incomplete).
 * - This Worker never places orders. Every alert asks the user to verify price in the broker/NSE app.
 *
 * Required bindings already used by the current deployment:
 *   DEVICE_TOKENS (Workers KV)
 *   HEALTH        (Workers KV)
 * Required secrets:
 *   FIREBASE_SERVICE_ACCOUNT_JSON
 *   ADMIN_SECRET
 */

const MAX_PLANS_PER_DEVICE = 40;
const MAX_CHECKS_PER_CRON = 3; // rotates through 25 candidates in at most ~9 one-minute runs
const PLAN_PREFIX = "plans:";
const ACCESS_TOKEN_KEY = "fcm:access-token";
const CRON_STATUS_KEY = "monitor:last-cron";
const WORKER_LABEL = "stock-analyse-push";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type,authorization",
  "cache-control": "no-store"
};

let memoryAccessToken = "";
let memoryAccessTokenExpiry = 0;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, "content-type": "application/json; charset=utf-8" }
});
const enc = value => new TextEncoder().encode(value);
const b64url = input => btoa(String.fromCharCode(...new Uint8Array(input)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const finite = value => typeof value === "number" && Number.isFinite(value);
const round2 = value => Math.round(value * 100) / 100;

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", enc(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}

function indiaClock(now = Date.now()) {
  // India is UTC+05:30 and has no daylight-saving adjustment.
  const shifted = new Date(now + 330 * 60 * 1000);
  return {
    date: shifted.toISOString().slice(0, 10),
    weekday: shifted.getUTCDay(),
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  };
}

function isIndiaMonitoringWindow(now = Date.now()) {
  const t = indiaClock(now);
  return t.weekday >= 1 && t.weekday <= 5 && t.minuteOfDay >= 560 && t.minuteOfDay < 920;
}

function indiaMarketCloseTimestamp(now = Date.now()) {
  const shifted = new Date(now + 330 * 60 * 1000);
  const closeAsUtc = Date.UTC(
    shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 15, 20, 0
  );
  return closeAsUtc - 330 * 60 * 1000;
}

function normalizePlan(input, now = Date.now()) {
  if (!input || typeof input !== "object") return null;
  const symbol = String(input.symbol || "").trim().toUpperCase();
  if (!/^(BO:)?[A-Z0-9&.-]{1,20}$/.test(symbol)) return null;

  // A holding is a position the user says they ALREADY own. It is watched for exit alerts only
  // (protective stop, profit targets). It needs no strategy validation and never places an order.
  if (input.kind === "holding") {
    const entry = Number(input.entry), stop = Number(input.stop);
    const target1 = Number(input.target1), target2 = Number(input.target2), target3 = Number(input.target3);
    if (![entry, stop, target1, target2, target3].every(finite)) return null;
    if (!(entry > 0 && stop > 0 && stop < target1 && target1 > entry && target2 > target1 && target3 > target2)) return null;
    return {
      id: ["HOLD", symbol, round2(entry).toFixed(2)].join("|"),
      symbol, agent: "You", mode: "holding", side: "long", direction: "HOLDING", quality: "OWN",
      trigger: round2(entry), zone: round2(entry), stop: round2(stop),
      target1: round2(target1), target2: round2(target2), target3: round2(target3),
      qty: finite(Number(input.qty)) ? Number(input.qty) : null,
      referencePrice: round2(entry), generatedAt: now, candleAt: now,
      expiresAt: now + 30 * 24 * 60 * 60_000,
      state: "triggered", enteredAt: now, target1Hit: false,
      lastPrice: null, lastQuoteAt: 0, lastEvent: "", updatedAt: now
    };
  }

  const mode = String(input.mode || "").toLowerCase();
  if (!["5m", "15m", "30m", "swing", "stocks"].includes(mode)) return null;

  // Current app backtest validates bullish/long setups. Bearish/short validation
  // has not yet been implemented, so short plans must not create actionable alerts.
  if (input.side !== "long" || input.direction !== "BULLISH" || input.classification !== "BULLISH") return null;
  if (input.validated !== true || input.quality === "WEAK") return null;

  const trigger = Number(input.trigger);
  const zone = Number(input.zone);
  const stop = Number(input.stop);
  const target1 = Number(input.target1);
  const target2 = Number(input.target2);
  const target3 = Number(input.target3);
  if (![trigger, zone, stop, target1, target2, target3].every(finite)) return null;
  if (!(trigger > 0 && stop > 0 && target1 > trigger && target2 > target1 && target3 > target2 && zone >= trigger && stop < trigger)) return null;

  const generatedAt = Number(input.generatedAt || now);
  const candleAt = Number(input.candleAt || 0);
  if (!finite(generatedAt) || generatedAt > now + 5 * 60_000 || now - generatedAt > 12 * 60 * 60_000) return null;
  if (!finite(candleAt) || candleAt <= 0 || candleAt > now + 60_000) return null;

  const expiry = ["5m", "15m", "30m"].includes(mode)
    ? indiaMarketCloseTimestamp(generatedAt)
    : generatedAt + (mode === "stocks" ? 7 : 5) * 24 * 60 * 60_000;
  if (expiry <= now) return null;

  const id = [symbol, mode, "long", round2(trigger).toFixed(2), round2(stop).toFixed(2)].join("|");
  return {
    id,
    symbol,
    agent: input.agent === "Steve" || mode === "stocks" ? "Steve" : "Tony",
    mode,
    side: "long",
    direction: "BULLISH",
    quality: String(input.quality || "MODERATE"),
    trigger: round2(trigger),
    zone: round2(zone),
    stop: round2(stop),
    target1: round2(target1),
    target2: round2(target2),
    target3: round2(target3),
    referencePrice: finite(Number(input.referencePrice)) ? round2(Number(input.referencePrice)) : null,
    generatedAt,
    candleAt,
    expiresAt: expiry,
    state: "waiting",
    target1Hit: false,
    lastPrice: null,
    lastQuoteAt: 0,
    lastEvent: "",
    updatedAt: now
  };
}

function yahooTicker(symbol) {
  if (symbol.startsWith("BO:")) return `${symbol.slice(3)}.BO`;
  return symbol.endsWith(".NS") ? symbol : `${symbol}.NS`;
}

async function fetchFreshNseQuote(symbol, now = Date.now()) {
  const ticker = yahooTicker(symbol);
  let lastError = "no response";
  for (const host of ["query1", "query2"]) {
    try {
      const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1d&interval=5m`;
      const response = await fetch(url, {
        headers: { accept: "application/json", "cache-control": "no-cache" }
      });
      if (!response.ok) {
        lastError = `Yahoo HTTP ${response.status}`;
        continue;
      }
      const payload = await response.json();
      const result = payload?.chart?.result?.[0];
      if (!result) {
        lastError = payload?.chart?.error?.description || "Yahoo returned no chart result";
        continue;
      }
      const meta = result.meta || {};
      const quote = result.indicators?.quote?.[0] || {};
      const times = Array.isArray(result.timestamp) ? result.timestamp : [];
      const closes = Array.isArray(quote.close) ? quote.close : [];
      let latestCandle = 0;
      for (let i = times.length - 1; i >= 0; i--) {
        if (finite(closes[i]) && closes[i] > 0) {
          latestCandle = Number(times[i]) * 1000;
          break;
        }
      }
      const metaTime = finite(meta.regularMarketTime) ? Number(meta.regularMarketTime) * 1000 : 0;
      const quoteAt = Math.max(latestCandle, metaTime);
      const price = finite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
        ? Number(meta.regularMarketPrice)
        : closes.slice().reverse().find(x => finite(x) && x > 0);
      if (!finite(price) || price <= 0) {
        lastError = "Yahoo returned no valid price";
        continue;
      }
      const ageMs = now - quoteAt;
      if (!quoteAt || ageMs < -60_000 || ageMs > 15 * 60_000) {
        lastError = `stale quote (${Math.round(ageMs / 60000)} min old)`;
        continue;
      }
      return {
        price: Number(price),
        quoteAt,
        source: "Yahoo Finance chart endpoint (unofficial; verify independently)",
        exchange: String(meta.exchangeName || "").toUpperCase()
      };
    } catch (error) {
      lastError = String(error?.message || error);
    }
  }
  throw new Error(lastError);
}

function evaluatePlan(plan, quote, now = Date.now()) {
  const next = { ...plan, lastPrice: round2(quote.price), lastQuoteAt: quote.quoteAt, updatedAt: now };
  if (next.state === "closed" || next.expiresAt <= now) {
    next.state = "closed";
    return { plan: next, event: "" };
  }

  const price = quote.price;
  if (next.state === "waiting") {
    if (price > next.zone) {
      next.state = "closed";
      next.lastEvent = "MISSED";
      return { plan: next, event: "MISSED" };
    }
    if (price >= next.trigger) {
      next.state = "triggered";
      next.enteredAt = now;
      next.lastEvent = "TRIGGER";
      return { plan: next, event: "TRIGGER" };
    }
    return { plan: next, event: "" };
  }

  // A sampled quote is not a tick-by-tick exchange feed. Stop is tested before
  // target milestones so the Worker never assumes an unseen favourable path.
  const effectiveStop = next.target1Hit ? Math.max(next.stop, next.trigger) : next.stop;
  if (price <= effectiveStop) {
    next.state = "closed";
    next.lastEvent = next.target1Hit ? "BREAKEVEN_STOP" : "STOP";
    return { plan: next, event: next.lastEvent };
  }
  if (price >= next.target3) {
    next.state = "closed";
    next.target1Hit = true;
    next.lastEvent = "TARGET3";
    return { plan: next, event: "TARGET3" };
  }
  if (price >= next.target2) {
    next.target1Hit = true;
    next.lastEvent = "TARGET2";
    return { plan: next, event: "TARGET2" };
  }
  if (price >= next.target1 && !next.target1Hit) {
    next.target1Hit = true;
    next.lastEvent = "TARGET1";
    return { plan: next, event: "TARGET1" };
  }
  return { plan: next, event: "" };
}

function eventCopy(plan, event, price) {
  const sampled = `Sampled price ₹${round2(price).toFixed(2)}; Yahoo quote may be delayed. Verify in your broker/NSE app. No order was placed.`;
  if (plan.agent === "You") {
    const mine = {
      STOP: [ `SELL alert · ${plan.symbol}`, `Price is at/below your protective stop ₹${plan.stop.toFixed(2)}. Consider exiting to limit the loss. ${sampled}` ],
      BREAKEVEN_STOP: [ `EXIT alert · ${plan.symbol}`, `After reaching Target 1, price is back at your buy price ₹${plan.trigger.toFixed(2)}. Consider exiting to protect your capital. ${sampled}` ],
      TARGET1: [ `${plan.symbol} · first profit target reached`, `Target 1 ₹${plan.target1.toFixed(2)} reached. Consider booking part profit; your stop is now your buy price ₹${plan.trigger.toFixed(2)}. ${sampled}` ],
      TARGET2: [ `${plan.symbol} · profit target reached`, `Target ₹${plan.target2.toFixed(2)} reached. Consider selling most or all of the position. ${sampled}` ],
      TARGET3: [ `${plan.symbol} · extended target reached`, `Target ₹${plan.target3.toFixed(2)} reached. Consider selling the rest. This monitor has closed the alert. ${sampled}` ]
    };
    return mine[event] || [ `${plan.symbol} alert`, sampled ];
  }
  const details = {
    TRIGGER: [ `${plan.agent} · ${plan.symbol} entry level reached`, `Entry trigger ₹${plan.trigger.toFixed(2)} reached. Check the live broker price and your plan. ${sampled}` ],
    MISSED: [ `${plan.agent} · ${plan.symbol} setup missed`, `Price moved above the entry zone ₹${plan.zone.toFixed(2)}. Do not chase; wait for a fresh scan. ${sampled}` ],
    STOP: [ `${plan.agent} · ${plan.symbol} stop level crossed`, `Price is at/below the planned stop ₹${plan.stop.toFixed(2)}. Review risk and broker position immediately. ${sampled}` ],
    BREAKEVEN_STOP: [ `${plan.agent} · ${plan.symbol} break-even level crossed`, `After Target 1, price returned to the entry/break-even area ₹${plan.trigger.toFixed(2)}. Review your position. ${sampled}` ],
    TARGET1: [ `${plan.agent} · ${plan.symbol} Target 1 reached`, `Target 1 ₹${plan.target1.toFixed(2)} reached. The app's plan moves its reference stop to break-even. ${sampled}` ],
    TARGET2: [ `${plan.agent} · ${plan.symbol} Target 2 reached`, `Target 2 ₹${plan.target2.toFixed(2)} reached. Review the remaining position and your broker order. ${sampled}` ],
    TARGET3: [ `${plan.agent} · ${plan.symbol} Target 3 reached`, `Target 3 ₹${plan.target3.toFixed(2)} reached. This monitor has closed this plan. ${sampled}` ]
  };
  return details[event] || [ `${plan.agent} · ${plan.symbol} alert`, sampled ];
}

async function getFirebaseAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (memoryAccessToken && memoryAccessTokenExpiry > now + 90) return memoryAccessToken;

  const cached = await env.HEALTH.get(ACCESS_TOKEN_KEY, "json").catch(() => null);
  if (cached?.accessToken && Number(cached.expiresAt) > now + 90) {
    memoryAccessToken = cached.accessToken;
    memoryAccessTokenExpiry = Number(cached.expiresAt);
    return memoryAccessToken;
  }

  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON secret is missing");
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!serviceAccount.client_email || !serviceAccount.private_key || !serviceAccount.project_id) {
    throw new Error("Firebase service account JSON is missing client_email, private_key or project_id");
  }

  const header = b64url(enc(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claim = b64url(enc(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  })));
  const unsigned = `${header}.${claim}`;
  const pem = serviceAccount.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", binary,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc(unsigned));
  const assertion = `${unsigned}.${b64url(signature)}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error("Google OAuth token request failed");
  memoryAccessToken = data.access_token;
  memoryAccessTokenExpiry = now + Math.min(Number(data.expires_in) || 3600, 3500);
  await env.HEALTH.put(ACCESS_TOKEN_KEY, JSON.stringify({
    accessToken: memoryAccessToken,
    expiresAt: memoryAccessTokenExpiry
  }), { expirationTtl: 3600 });
  return memoryAccessToken;
}

async function sendFcm(env, token, title, body, data = {}) {
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const bearer = await getFirebaseAccessToken(env);
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify({ message: {
      token,
      notification: { title, body },
      data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)])),
      android: { priority: "HIGH", notification: { channel_id: "stock_trade_alerts", sound: "default" } }
    }})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`FCM send failed (${response.status}): ${JSON.stringify(result)}`);
    error.status = response.status;
    error.fcmStatus = result?.error?.status || "";
    throw error;
  }
  return result;
}

async function requireRegisteredToken(payload, env) {
  const token = typeof payload?.token === "string" ? payload.token.trim() : "";
  if (token.length < 30 || token.length > 4096) return { error: "Invalid FCM token", status: 400 };
  const hash = await sha256Hex(token);
  const saved = await env.DEVICE_TOKENS.get(hash);
  if (!saved || saved !== token) return { error: "Device token is not registered. Open the app and refresh push registration.", status: 401 };
  return { token, hash };
}

async function syncPlans(request, env) {
  if (!env.DEVICE_TOKENS || !env.HEALTH) return json({ error: "Required KV bindings are missing" }, 500);
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  if (!Array.isArray(payload?.plans)) return json({ error: "plans must be an array" }, 400);

  const now = Date.now();
  const key = `${PLAN_PREFIX}${auth.hash}`;
  const oldRecord = await env.HEALTH.get(key, "json").catch(() => null) || {};
  const previous = new Map((Array.isArray(oldRecord.plans) ? oldRecord.plans : []).map(p => [p.id, p]));
  const normalized = [];
  for (const input of payload.plans.slice(0, MAX_PLANS_PER_DEVICE)) {
    const plan = normalizePlan(input, now);
    if (!plan) continue;
    const old = previous.get(plan.id);
    if (old) {
      plan.state = old.state || plan.state;
      plan.target1Hit = !!old.target1Hit;
      plan.enteredAt = old.enteredAt || 0;
      plan.lastPrice = finite(old.lastPrice) ? old.lastPrice : null;
      plan.lastQuoteAt = Number(old.lastQuoteAt) || 0;
      plan.lastEvent = old.lastEvent || "";
      // A holding that was closed by a stop alert is re-armed if the user later moves the stop.
      if (plan.mode === "holding" && old.state === "closed" && Math.abs(Number(old.stop) - plan.stop) > 0.005) {
        plan.state = "triggered"; plan.target1Hit = false; plan.lastEvent = "";
      }
    }
    normalized.push(plan);
  }

  // Merge rather than delete previously active plans. Old plans expire automatically;
  // the app also exposes a separate explicit Clear button.
  const merged = new Map(normalized.map(p => [p.id, p]));
  for (const old of previous.values()) {
    if (payload.replaceHoldings === true && old?.mode === "holding") continue;
    if (old?.id && Number(old.expiresAt) > now && !merged.has(old.id)) merged.set(old.id, old);
  }
  const plans = [...merged.values()]
    .filter(p => Number(p.expiresAt) > now)
    .sort((a, b) => Number(b.generatedAt) - Number(a.generatedAt))
    .slice(0, MAX_PLANS_PER_DEVICE);

  const record = {
    plans,
    cursor: Number(oldRecord.cursor) || 0,
    lastSyncAt: now,
    lastCheckAt: Number(oldRecord.lastCheckAt) || 0,
    lastError: oldRecord.lastError || ""
  };
  await env.HEALTH.put(key, JSON.stringify(record), { expirationTtl: 10 * 24 * 60 * 60 });
  return json({
    ok: true,
    synced: normalized.length,
    active: plans.filter(p => p.state !== "closed").length,
    maxPlans: MAX_PLANS_PER_DEVICE,
    note: "Only app-generated, backtest-validated long setups are monitored. No orders are placed."
  });
}

async function clearPlans(request, env) {
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  await env.HEALTH.delete(`${PLAN_PREFIX}${auth.hash}`);
  return json({ ok: true, cleared: true });
}

async function monitorStatus(request, env) {
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  const record = await env.HEALTH.get(`${PLAN_PREFIX}${auth.hash}`, "json").catch(() => null) || {};
  const plans = Array.isArray(record.plans) ? record.plans : [];
  return json({
    ok: true,
    active: plans.filter(p => p.state !== "closed" && Number(p.expiresAt) > Date.now()).length,
    total: plans.length,
    lastSyncAt: record.lastSyncAt || 0,
    lastCheckAt: record.lastCheckAt || 0,
    lastError: record.lastError || "",
    monitorMode: "background price-level monitoring only",
    source: "Yahoo Finance chart endpoint (unofficial; may be delayed)",
    cronSeen: !!(await env.HEALTH.get(CRON_STATUS_KEY))
  });
}

async function monitorOneDevice(keyName, env, now) {
  const hash = keyName.slice(PLAN_PREFIX.length);
  const raw = await env.HEALTH.get(keyName, "json").catch(() => null);
  if (!raw || !Array.isArray(raw.plans) || !raw.plans.length) return;

  const token = await env.DEVICE_TOKENS.get(hash);
  if (!token) return;

  const plans = raw.plans.slice();
  const activeIndexes = plans.map((p, i) => ({ p, i }))
    .filter(({ p }) => p.state !== "closed" && Number(p.expiresAt) > now)
    .map(x => x.i);
  if (!activeIndexes.length) {
    raw.plans = plans;
    raw.lastCheckAt = now;
    await env.HEALTH.put(keyName, JSON.stringify(raw), { expirationTtl: 10 * 24 * 60 * 60 });
    return;
  }

  // Holdings (exit alerts) are checked on every run; scan-based setups rotate as before.
  const holdIdx = activeIndexes.filter(i => plans[i].mode === "holding").slice(0, 10);
  const otherIdx = activeIndexes.filter(i => plans[i].mode !== "holding");
  const selected = holdIdx.slice();
  if (otherIdx.length) {
    const start = Math.abs(Number(raw.cursor) || 0) % otherIdx.length;
    const take = Math.min(MAX_CHECKS_PER_CRON, otherIdx.length);
    for (let n = 0; n < take; n++) selected.push(otherIdx[(start + n) % otherIdx.length]);
    raw.cursor = (start + take) % otherIdx.length;
  }
  const results = await Promise.all(selected.map(async index => {
    const plan = plans[index];
    try {
      const quote = await fetchFreshNseQuote(plan.symbol, now);
      const evaluated = evaluatePlan(plan, quote, now);
      return { index, ...evaluated, quote, error: "" };
    } catch (error) {
      return { index, plan, event: "", error: String(error?.message || error) };
    }
  }));

  const pendingNotifications = [];
  for (const item of results) {
    if (item.error) {
      raw.lastError = `${plans[item.index]?.symbol || "stock"}: ${item.error}`;
      continue;
    }
    const oldPlan = plans[item.index];
    if (item.event) {
      const dayKey = indiaClock(now).date;
      const dedupeKey = `${dayKey}|${oldPlan.symbol}|${oldPlan.mode}|${item.event}`;
      const sent = raw.sent && typeof raw.sent === "object" ? raw.sent : {};
      if (!sent[dedupeKey]) {
        const [title, body] = eventCopy(item.plan, item.event, item.quote.price);
        pendingNotifications.push({
          index: item.index,
          plan: item.plan,
          dedupeKey,
          title,
          body,
          data: {
            type: "trade_alert",
            event: item.event,
            symbol: item.plan.symbol,
            mode: item.plan.mode,
            agent: item.plan.agent,
            side: item.plan.side,
            signalId: item.plan.id,
            sampledPrice: round2(item.quote.price)
          }
        });
      } else {
        plans[item.index] = item.plan;
      }
    } else {
      plans[item.index] = item.plan;
    }
  }

  // Send one FCM event at a time. Record the state only after FCM accepts the message,
  // so a temporary send failure is retried on a later cron run.
  for (const notification of pendingNotifications) {
    try {
      await sendFcm(env, token, notification.title, notification.body, notification.data);
      plans[notification.index] = notification.plan;
      const sent = raw.sent && typeof raw.sent === "object" ? raw.sent : {};
      sent[notification.dedupeKey] = now;
      const sentKeys = Object.keys(sent);
      for (const oldKey of sentKeys.slice(0, Math.max(0, sentKeys.length - 100))) delete sent[oldKey];
      raw.sent = sent;
    } catch (error) {
      raw.lastError = String(error?.message || error);
      if (error?.fcmStatus === "UNREGISTERED" || error?.fcmStatus === "INVALID_ARGUMENT") {
        await env.DEVICE_TOKENS.delete(hash).catch(() => {});
        await env.HEALTH.delete(keyName).catch(() => {});
        return;
      }
    }
  }

  raw.plans = plans;
  raw.lastCheckAt = now;
  raw.lastError = raw.lastError || "";
  await env.HEALTH.put(keyName, JSON.stringify(raw), { expirationTtl: 10 * 24 * 60 * 60 });
}

async function runBackgroundMonitor(env) {
  const now = Date.now();
  if (!env.HEALTH || !env.DEVICE_TOKENS) throw new Error("HEALTH / DEVICE_TOKENS KV bindings are missing");
  const clock = indiaClock(now);
  if (!isIndiaMonitoringWindow(now)) return;

  // A holiday has no fresh 5-minute quote; quote freshness checks below fail closed.
  const listing = await env.HEALTH.list({ prefix: PLAN_PREFIX, limit: 10 });
  if (!listing.keys.length) return;
  // One device record per cron invocation keeps free-tier CPU/subrequest usage bounded.
  await monitorOneDevice(listing.keys[0].name, env, now);
  // Throttle heartbeat writes to stay comfortably inside the Workers KV Free quota.
  const lastCron = await env.HEALTH.get(CRON_STATUS_KEY, "json").catch(() => null);
  if (!lastCron || now - Number(lastCron.at || 0) >= 10 * 60_000) {
    await env.HEALTH.put(CRON_STATUS_KEY, JSON.stringify({ at: now, indiaDate: clock.date, mode: "monitoring" }), {
      expirationTtl: 10 * 24 * 60 * 60
    });
  }
}


/* ===== Zerodha Kite Connect: READ-ONLY (login, holdings, funds) =====================================
   Secrets live ONLY here as Cloudflare secrets: KITE_API_KEY and KITE_API_SECRET.
   The Android app never sees them. There is deliberately NO order-placement route in this Worker. */
const KITE_API = "https://api.kite.trade";
const KITE_STATE_PREFIX = "kite_state:";
const KITE_TOKEN_PREFIX = "kite_token:";
const kiteConfigured = env => !!(env && env.KITE_API_KEY && env.KITE_API_SECRET);
const kiteNotConfigured = () => json({ error: "Zerodha is not configured on the server (the KITE_API_KEY and KITE_API_SECRET secrets are missing).", code: "NOT_CONFIGURED" }, 501);
const htmlPage = (title, body) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui;padding:24px;max-width:480px;margin:auto"><h2>${title}</h2><p>${body}</p></body>`,
  { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

// Kite access tokens stop working around 06:00 IST every day, so keep the stored token until then.
export function nextKiteExpiryTtl(now = Date.now()) {
  const ist = new Date(now + 330 * 60_000);
  let expiry = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 6, 0, 0) - 330 * 60_000;
  if (expiry <= now + 60_000) expiry += 24 * 60 * 60_000;
  return Math.max(60, Math.floor((expiry - now) / 1000));
}
const kiteHeaders = (env, accessToken) => ({ "X-Kite-Version": "3", authorization: `token ${env.KITE_API_KEY}:${accessToken}` });

async function kiteLoginUrl(request, env) {
  if (!kiteConfigured(env)) return kiteNotConfigured();
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join("");
  await env.HEALTH.put(KITE_STATE_PREFIX + state, auth.hash, { expirationTtl: 600 });
  const url = `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(env.KITE_API_KEY)}&redirect_params=${encodeURIComponent("state=" + state)}`;
  return json({ ok: true, url });
}

async function kiteCallback(request, env) {
  if (!kiteConfigured(env)) return htmlPage("Zerodha not configured", "The server has no Kite API credentials.");
  const q = new URL(request.url).searchParams;
  const state = q.get("state") || "", requestToken = q.get("request_token") || "";
  const hash = state ? await env.HEALTH.get(KITE_STATE_PREFIX + state) : null;
  if (!hash) return htmlPage("Link expired", "This login link is not valid any more. Go back to the app and tap Connect Zerodha again.");
  await env.HEALTH.delete(KITE_STATE_PREFIX + state);
  if (q.get("status") !== "success" || !requestToken) return htmlPage("Zerodha login was not completed", "Nothing was connected. Go back to the app to try again.");
  try {
    const checksum = await sha256Hex(env.KITE_API_KEY + requestToken + env.KITE_API_SECRET);
    const response = await fetch(`${KITE_API}/session/token`, {
      method: "POST",
      headers: { "X-Kite-Version": "3", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ api_key: env.KITE_API_KEY, request_token: requestToken, checksum }).toString()
    });
    const data = await response.json().catch(() => null);
    const accessToken = data?.data?.access_token;
    if (!response.ok || !accessToken) return htmlPage("Zerodha rejected the login", "Go back to the app and try again.");
    await env.HEALTH.put(KITE_TOKEN_PREFIX + hash, JSON.stringify({ accessToken, userId: data.data.user_id || "", at: Date.now() }), { expirationTtl: nextKiteExpiryTtl() });
    return htmlPage("Zerodha connected (read-only)", "You can close this page and return to the app, then tap Import holdings. Orders can never be placed from this app.");
  } catch (error) {
    return htmlPage("Could not reach Zerodha", "Try again in a minute.");
  }
}

async function kiteRead(request, env, path, shape) {
  if (!kiteConfigured(env)) return kiteNotConfigured();
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  const saved = await env.HEALTH.get(KITE_TOKEN_PREFIX + auth.hash, "json").catch(() => null);
  if (!saved?.accessToken) return json({ error: "Zerodha is not connected today. Tap Connect Zerodha (Kite sessions expire every morning).", code: "NOT_CONNECTED" }, 401);
  try {
    const response = await fetch(KITE_API + path, { headers: kiteHeaders(env, saved.accessToken) });
    const data = await response.json().catch(() => null);
    if (response.status === 403 || data?.error_type === "TokenException") {
      await env.HEALTH.delete(KITE_TOKEN_PREFIX + auth.hash);
      return json({ error: "The Zerodha session expired. Tap Connect Zerodha again.", code: "SESSION_EXPIRED" }, 401);
    }
    if (!response.ok || data?.status !== "success") return json({ error: data?.message || `Zerodha returned HTTP ${response.status}` }, 502);
    return json({ ok: true, asOf: Date.now(), source: "Zerodha Kite Connect (read-only)", ...shape(data.data) });
  } catch (error) {
    return json({ error: "Could not reach Zerodha: " + String(error?.message || error) }, 502);
  }
}
const kiteHoldings = (request, env) => kiteRead(request, env, "/portfolio/holdings", rows => ({
  holdings: (Array.isArray(rows) ? rows : []).map(h => ({
    symbol: String(h.tradingsymbol || ""), exchange: String(h.exchange || ""), isin: String(h.isin || ""),
    qty: Number(h.quantity || 0) + Number(h.t1_quantity || 0), avg: Number(h.average_price), last: Number(h.last_price)
  })).filter(h => h.symbol && h.qty > 0 && h.avg > 0)
}));
const kiteFunds = (request, env) => kiteRead(request, env, "/user/margins", data => ({
  equity: { net: Number(data?.equity?.net ?? 0), cash: Number(data?.equity?.available?.cash ?? 0), live: Number(data?.equity?.available?.live_balance ?? 0) }
}));
async function kiteDisconnect(request, env) {
  if (!kiteConfigured(env)) return kiteNotConfigured();
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  const saved = await env.HEALTH.get(KITE_TOKEN_PREFIX + auth.hash, "json").catch(() => null);
  await env.HEALTH.delete(KITE_TOKEN_PREFIX + auth.hash);
  if (saved?.accessToken) {
    await fetch(`${KITE_API}/session/token?api_key=${encodeURIComponent(env.KITE_API_KEY)}&access_token=${encodeURIComponent(saved.accessToken)}`,
      { method: "DELETE", headers: kiteHeaders(env, saved.accessToken) }).catch(() => null);
  }
  return json({ ok: true, disconnected: true });
}

// A user-level test notification (the older /test-alert route needs the admin secret).
async function testMe(request, env) {
  const payload = await request.json().catch(() => null);
  const auth = await requireRegisteredToken(payload, env);
  if (auth.error) return json({ error: auth.error }, auth.status);
  const key = `testme:${auth.hash}`;
  if (await env.HEALTH.get(key)) return json({ error: "Please wait a minute between test notifications." }, 429);
  await env.HEALTH.put(key, "1", { expirationTtl: 60 });
  try {
    const result = await sendFcm(env, auth.token, "Stock Analyse test notification", "Push delivery works on this phone. This is not a trading signal.", { type: "test" });
    return json({ ok: true, messageId: result.name });
  } catch (error) {
    return json({ error: error.message }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        ok: true,
        service: WORKER_LABEL,
        mode: "background-price-monitor",
        backgroundMonitorSupported: true,
        tradingSignalsEnabled: false,
        zerodhaReadOnly: kiteConfigured(env),
        orderPlacement: "not implemented",
        strategyGeneration: "app-side only",
        notes: [
          "The app submits its validated Tony/Steve candidates to this Worker.",
          "The Worker monitors entry/stop/target levels and sends FCM notifications; it does not place orders.",
          "Yahoo Finance quotes are unofficial and may be delayed. Verify all prices with your broker/NSE."
        ]
      });
    }

    if (url.pathname === "/register" && request.method === "POST") {
      if (!env.DEVICE_TOKENS) return json({ error: "DEVICE_TOKENS KV binding missing" }, 500);
      const payload = await request.json().catch(() => null);
      const token = payload?.token;
      if (typeof token !== "string" || token.length < 30 || token.length > 4096) {
        return json({ error: "Invalid FCM token" }, 400);
      }
      const key = await sha256Hex(token);
      await env.DEVICE_TOKENS.put(key, token);
      return json({ ok: true, registered: true });
    }

    if (url.pathname === "/test-me" && request.method === "POST") return testMe(request, env);
    if (url.pathname === "/kite/login-url" && request.method === "POST") return kiteLoginUrl(request, env);
    if (url.pathname === "/kite/callback" && request.method === "GET") return kiteCallback(request, env);
    if (url.pathname === "/kite/holdings" && request.method === "POST") return kiteHoldings(request, env);
    if (url.pathname === "/kite/funds" && request.method === "POST") return kiteFunds(request, env);
    if (url.pathname === "/kite/disconnect" && request.method === "POST") return kiteDisconnect(request, env);
    if (url.pathname === "/sync-plans" && request.method === "POST") return syncPlans(request, env);
    if (url.pathname === "/clear-plans" && request.method === "POST") return clearPlans(request, env);
    if (url.pathname === "/monitor-status" && request.method === "POST") return monitorStatus(request, env);

    if (url.pathname === "/test-alert" && request.method === "POST") {
      if (!env.ADMIN_SECRET || request.headers.get("authorization") !== `Bearer ${env.ADMIN_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }
      const payload = await request.json().catch(() => null);
      const token = payload?.token;
      if (typeof token !== "string" || token.length < 30) {
        return json({ error: "Provide a valid registered device token" }, 400);
      }
      try {
        const result = await sendFcm(env, token, "Stock Analyse test notification",
          "FCM connection is working. This is not a trading signal.", { type: "test" });
        return json({ ok: true, messageId: result.name });
      } catch (error) {
        return json({ error: error.message }, 502);
      }
    }

    if (url.pathname === "/run-monitor" && request.method === "POST") {
      if (!env.ADMIN_SECRET || request.headers.get("authorization") !== `Bearer ${env.ADMIN_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }
      try {
        await runBackgroundMonitor(env);
        return json({ ok: true, message: "Monitor tick completed (only during NSE weekday monitoring hours)." });
      } catch (error) {
        return json({ error: String(error?.message || error) }, 500);
      }
    }

    return json({ error: "Not found" }, 404);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runBackgroundMonitor(env).catch(async error => {
      console.error("Stock Analyse background monitor failed:", error);
      try {
        await env.HEALTH?.put(CRON_STATUS_KEY, JSON.stringify({ at: Date.now(), error: String(error?.message || error) }), {
          expirationTtl: 10 * 24 * 60 * 60
        });
      } catch (_) {}
    }));
  }
};

// Exported only to allow local/static validation; Cloudflare uses the default export above.
export { normalizePlan, evaluatePlan, indiaClock, isIndiaMonitoringWindow };
