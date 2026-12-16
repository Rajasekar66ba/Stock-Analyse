STOCK ANALYSE — PERMANENT RELEASE SIGNING

This project builds a signed Android RELEASE APK using a persistent keystore
stored in GitHub Actions repository secrets.

REQUIRED REPOSITORY SECRETS
- ANDROID_KEYSTORE_BASE64: Base64 contents of stock-analyse-release.jks
- ANDROID_KEYSTORE_PASSWORD: keystore password
- ANDROID_KEY_ALIAS: stockanalyse
- ANDROID_KEY_PASSWORD: key password (if you pressed Enter to reuse the
  keystore password during key generation, use the same password here)

BUILD
1. Replace the files in your existing Stock-Analyse GitHub repository with
   the contents of this ZIP. Keep the repository name and appId unchanged.
2. Confirm all four repository secrets above exist.
3. Open Actions and run "Build Android Release APK", or push to main/master.
4. Download the artifact named stock-analyse-release-apk.
5. Install app-release.apk on the phone.

UPDATES
The workflow uses the same GitHub Secrets keystore for every build and sets
versionCode from the GitHub Actions run number. Before publishing the artifact,
it verifies the APK signature with apksigner and checks that the package name
remains com.mystocks.app. Keep the keystore and its
passwords backed up securely. Never commit the .jks file or passwords.

ONE-TIME MIGRATION
The currently installed debug-signed app may need to be uninstalled once
because its signing certificate differs from this new permanent release key.
After installing the first APK from this workflow, future APKs signed with
this same keystore can update it without uninstalling, provided the appId
remains com.mystocks.app.

The APK build has not been run by this ZIP preparation step; run the GitHub
Actions workflow to verify the Android build and signed artifact.


MULTI-SOURCE GLOBAL NEWS INTELLIGENCE
- GDELT public news index (JSON)
- Google News search RSS
- BBC Business RSS
- CNBC World RSS
- MarketWatch RSS

The app requests feeds independently and in parallel. One provider's HTTP 429,
timeout, or outage does not stop other feeds. Results are cached locally with
collection timestamps and per-feed status. Similar headlines are grouped and
the UI shows distinct publisher corroboration and source links. Provider
availability and cross-origin access can vary by network/device. If all feeds
fail, the last cached collection remains visible.

News labels are headline-level triage only. Cross-source corroboration improves
confidence that a report is being covered; it does not prove causality or
predict price direction. Verify publisher reports, official filings and live
market data before making any trade. No news-only BUY/SELL execution.


TRADING ASSISTANT SEPARATION
- Tony tab: Intraday (5m/15m/30m) and Swing (daily) scans only.
- Steve tab: independent NSE EQ delivery-only scanner using daily candles and a separate Top 25 cache/results store.
- Steve's scan is long-only and does not share the Tony Top 25 result list.
- Both assistants provide research/paper simulation signals only; no broker orders are sent.


FIREBASE CLOUD MESSAGING CLIENT SETUP
- google-services.json may be stored at the repository root or at android/app/google-services.json; the workflow preserves/restores either location during CI.
- @capacitor/push-notifications is installed and Android registers for FCM after notification permission is granted.
- After FCM registration, the app POSTs { token } to https://stock-analyse-push.rajasekar66ba.workers.dev/register. The Worker should respond with JSON { ok: true, registered: true } and allow the app origin via CORS.
- Settings now shows FCM registration status, provides Refresh / retry registration, and copies the current token without USB debugging.
- The app creates the `stock_trade_alerts` Android notification channel used by the Worker and enables foreground alert/sound presentation.
- The app records server registration success/failure locally and attempts registration again whenever Android issues a new FCM registration token.
- FCM tokens are stored locally on the device. Do not publish tokens or send them to an untrusted endpoint.
- IMPORTANT: This ZIP includes the Android push-registration client only. It does NOT yet include a deployed, trusted market-monitoring backend. Therefore it cannot independently generate BUY/SELL alerts while the app is closed. A server-side service must fetch/validate market data, apply Tony/Steve rules, enforce market hours and stale-data guards, and send FCM messages using Firebase Admin credentials. Never place service-account credentials in the app or repository.
- Android 13+ requires notification permission. Users must allow notifications and disable restrictive battery/background limits where applicable. Delivery is subject to Android/OEM and network policies.
- A push message is an alert to review, not an instruction or guaranteed profitable trade.


NSE strategy module update (16 Dec 2026)
- Added 20-period Bollinger Bands (2 standard deviations), rolling Fibonacci retracement/extension context, confirmed-pivot RSI divergence, and 20-bar price/volume breakout/breakdown checks to Tony/Steve reports.
- Added a 24-hour broad news sentiment context using the app's existing multi-source headline cache. Headlines are not a company-specific forecast; direct symbol/company mentions are counted separately.
- Existing momentum, RSI, EMA, MACD, Supertrend, ATR, VWAP, NSE EQ scanner, and daily swing logic remain.
- Missing verified NSE F&O open-interest/delivery percentage data is shown as unavailable and is not fabricated or scored. A licensed/verified feed is required to activate it.
- The new confluence modules are not included in historical hit-rate calculations. Do not interpret these indicators as independently backtested or as a promise of returns.


BACKGROUND TONY / STEVE PRICE MONITOR (NEW)
==========================================

This update adds server-side monitoring of validated plans generated by the app.
It does NOT run a full independent NSE scanner on Cloudflare and does NOT place orders.

How it works:
1. Open Stock Analyse and run Tony Top 25 and/or Steve Top 25 while the app is open.
2. The app uploads only eligible backtest-validated bullish/long plans to the registered device's Cloudflare Worker record.
3. The Worker samples Yahoo Finance 5-minute chart quotes during NSE weekday market hours.
4. It sends FCM alerts once for entry trigger, missed entry, stop, Target 1, Target 2 and Target 3 / exit milestones.
5. Alerts are price-level notifications only. They are not orders, guaranteed signals or exchange-authoritative quotes.

Cloudflare deployment:
- Replace the current stock-analyse-push Worker code with cloudflare/stock-analyse-push-worker.js.
- Keep the existing KV bindings named DEVICE_TOKENS and HEALTH.
- Keep the existing secrets FIREBASE_SERVICE_ACCOUNT_JSON and ADMIN_SECRET.
- Add one Cron Trigger: * 3-10 * * 1-5 (UTC). The Worker itself filters to 09:20-15:20 India time.
- The free-tier monitor checks up to three plans per one-minute cron run. A 25-plan queue rotates in about nine minutes.
- Confirm Settings > Triggers shows the Cron Trigger after deployment.

Android:
- Build and install the updated APK after updating root index.html and www/index.html.
- Open Settings > Background Tony / Steve alerts > Sync validated plans.
- Use Clear monitors to stop monitoring existing uploaded plans.

Current safeguards / limitations:
- Only long-side plans with the app's current historical validation are uploaded. Short-side backtesting is not yet complete, so short alerts are disabled.
- F&O open interest is not used because no verified contract-level feed is configured.
- Steve is a daily technical/delivery-style screen; verified NSE deliverable quantity/percentage is not available in the current price feed.
- Yahoo Finance is unofficial and may be delayed, incomplete or unavailable. Stale quotes are skipped. Verify every alert in your broker/NSE app.
- The Worker does not independently recompute the app's full strategy or scan the entire NSE universe. New candidates require a fresh Tony/Steve app scan.
- No broker order placement or auto-trading is implemented.
