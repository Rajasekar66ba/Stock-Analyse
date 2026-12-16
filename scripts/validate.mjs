
import fs from 'node:fs';
import vm from 'node:vm';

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
  'window.__handleAppBack',
  'paper trading'
]) {
  if (!web.toLowerCase().includes(marker.toLowerCase())) {
    fail(`Expected app feature marker missing: ${marker}`);
  }
}

console.log('Validation passed: Capacitor web entry point, valid JavaScript, and required features.');
