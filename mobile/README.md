# Zandronum HTML5 for Android

The website's game as an Android app (Capacitor 8, ShareDoom's `mobile/`), released as an `.apk`
on GitHub Releases. It carries the published site (`build/site/`: the shell, the built engine, the
free WADs), so single player works with no connection, on the whole screen (immersive: bars
hidden, a swipe from the edge shows them), in landscape either way up, with the screen kept on.
Its page is `https://localhost/`: the mods server's `ALLOWED_ORIGINS` (`server/wrangler.jsonc`)
and the relay's origins (`relay/zandronum-relay.mjs`) include it. The Recommended mods are never
inside the app: it fetches them through the server, as the website does.

Online, the app reaches game servers straight over its own UDP (the `ZanUdp` plugin,
`UdpPlugin.java`; src/net/direct.js), with the player's own address and no relay, as the desktop
Zandronum does; Settings > App > Online can send it through the relay instead. The server list still
comes from the relay's `/servers`.

Android's back gesture: Zandronum's own menu goes back a step, a game opens the touch quick menu
(or closes it), the shell's menus go back, the main menu puts the app in the background.

An app from outside a store cannot update itself, and it never installs anything silently: on
start and every 6 hours it asks the GitHub API for the latest release of `REPO`
(`src/offline/native.js`: `AgitationSkeleton/zandronum-html5`) and, when it is newer and has an `.apk`, the
main menu says "VERSION X IS OUT - CLICK TO DOWNLOAD", which opens the `.apk` in the system
browser. Android installs it over the app only if it is signed with the same key.

The launcher icons and splash screens are Freedoom's status-bar face (BSD), drawn by
`tools/make_app_icons.py --android`.

## Building

Needs Node 22+, JDK 21 and the Android SDK (platform 36, build-tools 36), with `JAVA_HOME` and
`ANDROID_HOME` set.

```
powershell -File tools/build_engine.ps1     # dist/engine/
python tools/build_site.py                  # build/site/
cd mobile
npm install
npm run sync                                # build/site -> www/ -> android/ (web.mjs, cap sync)
cd android
.\gradlew.bat assembleDebug                 # app/build/outputs/apk/debug/app-debug.apk
.\gradlew.bat assembleRelease "-PversionCode=1" "-PversionName=1.0.0"   # signed if ZANDRONUM_KEYSTORE is set
```

(In PowerShell, quote Gradle `-P` arguments: unquoted, `-PversionName=1.0.0` is split at the dot.)

## Releases and the signing key

The **App** workflow (`.github/workflows/app.yml`) builds the release APK on a version tag (and by
hand, Actions > App > Run workflow, as a draft), as `Zandronum-HTML5-<version>-android.apk` in the
release; its version code is the workflow's run number (always higher than the last).

It is signed with the release key, read by Gradle from `ZANDRONUM_KEYSTORE` (the keystore's path),
`ZANDRONUM_KEYSTORE_PASSWORD`, `ZANDRONUM_KEY_ALIAS` and `ZANDRONUM_KEY_PASSWORD`. In the workflow
these come from the repository secrets:

- `ZANDRONUM_KEYSTORE_BASE64` (the keystore file, base64)
- `ZANDRONUM_KEYSTORE_PASSWORD`
- `ZANDRONUM_KEY_ALIAS`
- `ZANDRONUM_KEY_PASSWORD`

The keystore lives outside the repository and must be backed up. **An update signed with another
key will not install over the app**: lose the key and every player has to uninstall and install
afresh. A new key for `xyz.viosarcade.zandronum` (not ShareDoom's), e.g.:

```
keytool -genkeypair -v -keystore zandronum-release.jks -alias zandronum -keyalg RSA -keysize 4096 -validity 36500
```

## No store, no iOS app

Not on Google Play or the App Store for now. iPhones and iPads install the website from Safari
(Share, Add to Home Screen), which plays single player offline too.
