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
versionCode from the GitHub Actions run number. Keep the keystore and its
passwords backed up securely. Never commit the .jks file or passwords.

ONE-TIME MIGRATION
The currently installed debug-signed app may need to be uninstalled once
because its signing certificate differs from this new permanent release key.
After installing the first APK from this workflow, future APKs signed with
this same keystore can update it without uninstalling, provided the appId
remains com.mystocks.app.

The APK build has not been run by this ZIP preparation step; run the GitHub
Actions workflow to verify the Android build.
