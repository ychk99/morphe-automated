# morphe-automated

Builds Morphe-patched Android apps on GitHub Actions, signs them with your own key, and publishes releases that
[Obtainium](https://github.com/ImranR98/Obtainium) updates from. A daily job builds an app only when its inputs changed.

Apps: YouTube, Reddit ([Morphe](https://github.com/MorpheApp/morphe-patches)), YouTube Music
([Morphe plus Remember audio/video mode](https://github.com/ychk99/morphe-patches-plus)), X
([piko-newx](https://github.com/crimera/piko-newx)), TikTok
([HushFeed](https://github.com/SysAdminDoc/HushFeed)), Gboard
([Gboard Patches](https://github.com/jasonwu1994/Gboard-patches)), Komoot
([riky's patches](https://github.com/riky-dev/morphe-patches)), Duolingo
([hoo-dles' patches](https://github.com/hoo-dles/morphe-patches)), Brave
([kveld's patches](https://github.com/kveld9/kveld-morphe-patches)). Add apps or patch repos with a TOML file
in `config/`.

## Setup

1. `mise install`, then `mise run keystore:init`. It writes `release.p12`, `release.p12.password` and
   `config/signing.toml` (public fingerprint, commit it).
2. Create a GitHub environment named `release` and run the `gh secret set` commands the previous step printed.
3. Back up the key offline. Losing it means every install must be removed and reinstalled.
4. Run the **Daily build** workflow once with _force_.

Obtainium reads releases straight from this public repo — the links below work without any token. `mise run obtainium` reprints them; it reads the repo from `origin`.

| App           | Obtainium                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Brave         | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.brave.browser%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22Brave%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ebrave%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ebrave-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                               |
| Duolingo      | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.duolingo%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22Duolingo%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eduolingo%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eduolingo-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                           |
| Gboard        | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.google.android.inputmethod.latin%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22Gboard%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Egboard%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Egboard-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                         |
| Komoot        | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22de.komoot.android%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22Komoot%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ekomoot%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ekomoot-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                            |
| Reddit        | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.reddit.frontpage%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22Reddit%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ereddit%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ereddit-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                         |
| TikTok        | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.zhiliaoapp.musically%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22TikTok%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Etiktok%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Etiktok-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                     |
| X             | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.twitter.android%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22X%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ex%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ex-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                                         |
| YouTube Music | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.google.android.apps.youtube.music%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22YouTube%20Music%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eyoutube-music%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eyoutube-music-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D) |
| YouTube       | [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.google.android.youtube%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fteyd%2Fmorphe-automated%22%2C%22author%22%3A%22teyd%22%2C%22name%22%3A%22YouTube%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eyoutube%3A%5C%22%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eyoutube-arm64-v8a%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Afalse%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22trackOnly%5C%22%3Afalse%7D%22%2C%22overrideSource%22%3Anull%7D)                                |

YouTube and YouTube Music need [MicroG-RE](https://github.com/MorpheApp/MicroG-RE) installed.

## When it builds

An app rebuilds when its latest release's stored fingerprint differs from the current one:

- a new **stable** patch release that has been public for 6 hours (piko-newx sometimes hotfixes within minutes);
- a new supported app version (newest non-experimental);
- a new Morphe CLI **major or minor** version;
- changed app config, or a different signing certificate.

Publishing rechecks inputs and skips unchanged apps, even in a forced workflow run. To rebuild an
unchanged APK locally without publishing, use `mise run build <app>`. An unreadable latest release
manifest fails the check rather than being treated as a new app.

Every build verifies the stock APK's signature with apksigner before patching, so a local build needs
the Android SDK build-tools and `ANDROID_HOME` (GitHub's Ubuntu runners have both).

When no source can supply the newest supported version, the build takes the next older supported one,
down to the version of the app's latest release and never below it, and names the release after the
version it built. If that build is already published or nothing can be downloaded, the run publishes
nothing and shows a warning. Once the patch release that supports the newest version has been out for
48 hours and still no source has that version, the build fails instead, after publishing any older
version it could build, so the daily run is red until a source has it. A pinned `version` is built as
is.

## Known limits

- Stock APKs come from the vendor's GitHub releases when it publishes them there (Brave), then from
  APKPure (the version list its own app reads; plain APKs only), then from j-hc's stock APK mirror on the
  Internet Archive (`jhc-apks`, which holds the YouTube and YouTube Music versions the Morphe patches
  target; plain APKs only, and only when the manifest inside names the package and version of the file
  name), then from APKMirror. Uptodown rarely helps: its page lists only the latest 20 versions, and its
  downloads need an interactive captcha.
- CI fetches APKMirror through trawl, because GitHub's own IPs are blocked. Since December 2026 its pages
  load through trawl but its download links answer the runners with 403, so CI can only build a version
  that APKPure or the Internet Archive mirror has.

## Legal

This publishes modified proprietary apps and may draw DMCA notices. On one, run
`mise run takedown <app> --repo <you>/<repo>`, commit the config change, and do not republish.
