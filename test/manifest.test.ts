import { describe, expect, it } from "vite-plus/test";
import { apkManifest, readManifest } from "../src/apk/manifest.ts";
import { zipEntry } from "../src/apk/signature.ts";
import { compiledManifest } from "./helpers/manifest.ts";
import { zip } from "./helpers/zip.ts";

const app = { packageName: "com.google.android.youtube", versionName: "21.35.448" };

describe("readManifest", () => {
  it("reads the package and version name from a UTF-16 or a UTF-8 string pool", () => {
    expect(readManifest(compiledManifest(app))).toEqual(app);
    expect(readManifest(compiledManifest({ ...app, utf8: true }))).toEqual(app);
  });

  it("reads strings long enough for a two-part length", () => {
    const long = { packageName: `com.example.${"a".repeat(300)}`, versionName: "1.0" };

    expect(readManifest(compiledManifest(long))).toEqual(long);
    expect(readManifest(compiledManifest({ ...long, utf8: true }))).toEqual(long);
  });

  it("finds android:versionName by its resource ID when its name is blank", () => {
    expect(readManifest(compiledManifest({ ...app, blankNames: true }))).toEqual(app);
  });

  it("reports no version name when it is a resource reference", () => {
    expect(readManifest(compiledManifest({ ...app, versionNameIsReference: true }))).toEqual({
      packageName: app.packageName,
      versionName: undefined,
    });
  });

  it("refuses anything but a compiled manifest", () => {
    expect(() => readManifest(new TextEncoder().encode("<manifest package='x'/>"))).toThrow(
      /not a compiled XML/,
    );

    expect(() => readManifest(compiledManifest({ ...app, element: "application" }))).toThrow(
      /not <manifest>/,
    );

    expect(() => readManifest(compiledManifest(app).subarray(0, 100))).toThrow();
  });
});

describe("apkManifest", () => {
  it("reads the manifest of an APK, stored or compressed", () => {
    const manifest = compiledManifest(app);

    for (const deflate of [false, true]) {
      const apk = zip([
        { name: "classes.dex", data: Uint8Array.of(1, 2, 3) },
        { name: "AndroidManifest.xml", data: manifest, deflate },
      ]);

      expect(zipEntry(apk, "AndroidManifest.xml")).toEqual(manifest);
      expect(apkManifest(apk)).toEqual(app);
    }
  });

  it("fails for an archive without a manifest", () => {
    const archive = zip([{ name: "classes.dex", data: Uint8Array.of(1) }]);

    expect(zipEntry(archive, "AndroidManifest.xml")).toBeUndefined();
    expect(() => apkManifest(archive)).toThrow(/no AndroidManifest.xml/);
  });
});
