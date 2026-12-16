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
