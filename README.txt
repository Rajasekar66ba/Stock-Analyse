MY STOCKS — NSE MARKET WATCH

WHAT THIS PROJECT IS
A mobile-friendly NSE stock watchlist and historical price screener packaged for Android with Capacitor.

FEATURES
- Default NSE watchlist, editable in Settings
- Historical price data and recent trend chart
- 6-month momentum, 52-week high distance, 200-day trend
- Historical volatility and peak-to-trough drawdown
- Historical rolling 12-month target-hit percentage (when enough history is available)
- Fit score based on transparent historical indicators; not a prediction or recommendation
- Search, sorting, CSV export, cached last result
- Android packaging through GitHub Actions

BUILD ANDROID APK WITH GITHUB
1. Create/open your GitHub repository.
2. Upload the CONTENTS of this folder to the repository root. Include the hidden .github folder.
3. Open the repository's Actions tab.
4. Choose "Build APK" and click "Run workflow" (or push a commit to trigger it).
5. When the run succeeds, open it and download the "my-stocks-apk" artifact.
6. Extract the artifact and install app-debug.apk on your Android phone. You may need to allow installation from your browser/file manager.

LOCAL WEB PREVIEW
Open www/index.html in a modern browser. Some browsers/data providers block direct market-data requests (CORS). If that happens, use the Android build or configure a trusted market-data API/backend. The app displays an explanatory error rather than inventing live prices.

DATA AND IMPORTANT LIMITATIONS
- Price history is requested from Yahoo Finance's chart endpoint. It is an unofficial source and may change, delay, throttle, or block requests.
- Prices are historical daily closes, not guaranteed live quotes.
- The app does not currently fetch fundamentals such as P/E, ROE or ROCE.
- Screening scores are descriptive calculations on historical data, not investment advice or predictions. Verify all information independently.
- This workflow produces a debug APK for testing. A signed release build is needed for public distribution / Play Store publishing.

APP ID: com.mystocks.app
APP NAME: My Stocks
