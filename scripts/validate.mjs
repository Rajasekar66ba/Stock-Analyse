
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const root = fs.readFileSync('index.html', 'utf8');
const web = fs.readFileSync('www/index.html', 'utf8');

const fail = (message) => {
  console.error(`VALIDATION FAILED: ${message}`);
  process.exit(1);
};

if (!root.trim()) fail('Root index.html is empty.');
if (!web.trim()) fail('www/index.html is empty.');
if (root !== web) fail('Root index.html and www/index.html must be identical.');

const match = web.match(/<script>([\s\S]*?)<\/script>/i);
if (!match) fail('No inline application script found.');

try {
  new vm.Script(match[1], {
    filename: 'www/index.html:inline-script'
  });
} catch (error) {
  fail(`JavaScript syntax error: ${error.message}`);
}

for (const marker of [
  'data-u="pf"',
  'data-u="pk"',
  'data-u="my"',
  'data-u="ts"',
  'data-u="steve"',
  'Steve · Stocks / Delivery',
  'data-u="news"',
  'data-m="in"',
  'data-m="us"',
  'Global Trade & Market Intelligence',
  'function tonyReport',
  'function BOLL(',
  'function FIB(',
  'function RSIDivergence(',
  'function PRICEVOL(',
  'function marketSentimentSnapshot(',
  'NSE strategy modules',
  'No verified NSE F&O open-interest feed is configured.',
  'function syncBackgroundPlans()',
  'function clearBackgroundPlans()',
  'backgroundMonitorStatus',
  'sync-plans',
  'window.__handleAppBack',
  'paper trading'
]) {
  if (!web.toLowerCase().includes(marker.toLowerCase())) {
    fail(`Expected app feature marker missing: ${marker}`);
  }
}


const workerPath = 'cloudflare/stock-analyse-push-worker.js';
if (!fs.existsSync(workerPath)) fail('Cloudflare background monitor Worker file is missing.');
const worker = fs.readFileSync(workerPath, 'utf8');
for (const marker of [
  'async scheduled(_event, env, ctx)',
  '"/sync-plans"',
  '"/clear-plans"',
  '"/monitor-status"',
  'MAX_CHECKS_PER_CRON = 3',
  'No order was placed',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'DEVICE_TOKENS',
  'HEALTH'
]) {
  if (!worker.includes(marker)) fail(`Cloudflare Worker marker missing: ${marker}`);
}

// Exercise plan gating, milestone transitions and local Worker API routes before APK packaging.
try {
  execFileSync(process.execPath, ['scripts/test-worker.mjs'], { stdio: 'inherit' });
} catch (error) {
  fail(`Background Worker unit tests failed: ${error.message}`);
}

console.log('Validation passed: app JavaScript, Capacitor mirror, background alert hooks and Worker routes.');
