import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, type Schema } from "effect";
import { archiveSource, mirrorPaths } from "../src/apk/archive.ts";
import type { ApkRequest } from "../src/apk/source.ts";
import { WebError } from "../src/domain/errors.ts";
import type { WebClient } from "../src/services/Web.ts";
import { compiledManifest } from "./helpers/manifest.ts";
import { zip } from "./helpers/zip.ts";

const packageName = "com.google.android.youtube";

const request: ApkRequest = {
  packageName,
  version: "21.35.448",
  arch: "arm64-v8a",
  apkFileType: "APK_REQUIRED",
  download: {},
  destination: "/tmp/work/stock",
};

const universal = `apks/${packageName}/${packageName}-21.35.448-all.apk`;

/** The answer of `/metadata/jhc-apks/files`, trimmed to the names. */
const listing = (...names: ReadonlyArray<string>): Schema.Json => ({
  result: names.map((name) => ({ name, source: "original", format: "Android Package Archive" })),
});

const apk = (version: string, libraries: ReadonlyArray<string>, apkPackage = packageName) =>
  zip([
    {
      name: "AndroidManifest.xml",
      data: compiledManifest({ packageName: apkPackage, versionName: version }),
      deflate: true,
    },
    ...libraries.map((abi) => ({ name: `lib/${abi}/libx.so`, data: Uint8Array.of(1) })),
  ]);

const zipHead = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

/** Google's certificate for YouTube, as Morphe's patch list gives it. */
const signatures = ["5aad2bee6db95d17e05a08d7d1e64c10a1511879154483916b6ae6c7fd9cb0c6"];

/** A fake client and file system: the file list and the APK every download "writes". */
const setup = (files: Schema.Json, file: Uint8Array, head = zipHead, known = signatures) => {
  const downloads: string[] = [];

  const web: WebClient = {
    text: () => Effect.die("unused"),
    json: (url) =>
      url === "https://archive.org/metadata/jhc-apks/files"
        ? Effect.succeed(files)
        : Effect.die(`unexpected ${url}`),
    download: (url) =>
      Effect.sync(() => {
        downloads.push(url);

        return { sha256: "aa", size: file.length, head };
      }),
  };

  const fs = FileSystem.makeNoop({ readFile: () => Effect.succeed(file) });

  return { source: archiveSource(web, fs, known), downloads };
};

describe("mirrorPaths", () => {
  it("looks for the architecture's own file before the universal one", () => {
    assert.deepStrictEqual(mirrorPaths("com.example.music", "9.35.54", "arm64-v8a"), [
      "apks/com.example.music/com.example.music-9.35.54-arm64-v8a.apk",
      "apks/com.example.music/com.example.music-9.35.54-all.apk",
    ]);

    assert.strictEqual(
      mirrorPaths("com.example.music", "9.35.54", "armeabi-v7a")[0],
      "apks/com.example.music/com.example.music-9.35.54-arm-v7a.apk",
    );
  });
});

describe("archiveSource", () => {
  it.effect("downloads the universal APK of the wanted version", () =>
    Effect.gen(function* () {
      const { source, downloads } = setup(
        listing(universal, `apks/${packageName}/${packageName}-21.47.483-all.apk`),
        apk("21.35.448", ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"]),
      );

      const file = yield* source.fetch(request);

      assert.strictEqual(file.source, "archive.org");
      assert.strictEqual(file.kind, "apk");
      assert.strictEqual(file.path, "/tmp/work/stock.apk");
      assert.deepStrictEqual(downloads, [`https://archive.org/download/jhc-apks/${universal}`]);
    }),
  );

  it.effect("prefers the file built for the wanted architecture", () =>
    Effect.gen(function* () {
      const music = "com.google.android.apps.youtube.music";
      const path = (label: string) => `apks/${music}/${music}-9.35.54-${label}.apk`;

      const { source, downloads } = setup(
        listing(path("arm-v7a"), path("arm64-v8a")),
        apk("9.35.54", ["arm64-v8a"], music),
      );

      yield* source.fetch({ ...request, packageName: music, version: "9.35.54" });

      assert.deepStrictEqual(downloads, [
        `https://archive.org/download/jhc-apks/${path("arm64-v8a")}`,
      ]);
    }),
  );

  it.effect("is not used for an app whose publisher's certificate is unknown", () =>
    Effect.gen(function* () {
      const { source, downloads } = setup(
        listing(universal),
        apk("21.35.448", ["arm64-v8a"]),
        zipHead,
        [],
      );

      const error = yield* Effect.flip(source.fetch(request));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "no known signing certificate");
      assert.deepStrictEqual(downloads, []);
    }),
  );

  it.effect("reports a version the mirror does not hold as not found", () =>
    Effect.gen(function* () {
      const { source, downloads } = setup(listing(universal), apk("21.35.448", []));
      const error = yield* Effect.flip(source.fetch({ ...request, version: "21.30.216" }));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "21.30.216 not in the mirror");
      assert.deepStrictEqual(downloads, []);
    }),
  );

  it.effect("refuses a file whose manifest names another version or package", () =>
    Effect.gen(function* () {
      const older = yield* Effect.flip(
        setup(listing(universal), apk("21.35.447", ["arm64-v8a"])).source.fetch(request),
      );

      assert.strictEqual(older._tag, "ApkNotFound");
      assert.include(older.message, `${universal} holds ${packageName} 21.35.447`);

      const other = yield* Effect.flip(
        setup(listing(universal), apk("21.35.448", [], "com.instagram.android")).source.fetch(
          request,
        ),
      );

      assert.strictEqual(other._tag, "ApkNotFound");
      assert.include(other.message, "holds com.instagram.android 21.35.448");
    }),
  );

  it.effect("refuses an APK built for another architecture", () =>
    Effect.gen(function* () {
      const { source } = setup(listing(universal), apk("21.35.448", ["armeabi-v7a"]));
      const error = yield* Effect.flip(source.fetch(request));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "armeabi-v7a libraries, not arm64-v8a");
    }),
  );

  it.effect("treats an unreachable or unexpected file list and a non-APK download as blocked", () =>
    Effect.gen(function* () {
      const down: WebClient = {
        text: () => Effect.die("unused"),
        json: (url) => Effect.fail(new WebError({ url, status: 503, message: "HTTP 503" })),
        download: () => Effect.die("unused"),
      };

      const fs = FileSystem.makeNoop({});
      const unreachable = yield* Effect.flip(archiveSource(down, fs, signatures).fetch(request));

      assert.strictEqual(unreachable._tag, "SourceBlocked");
      assert.include(unreachable.message, "HTTP 503");

      const unexpected = yield* Effect.flip(setup({}, apk("21.35.448", [])).source.fetch(request));

      assert.strictEqual(unexpected._tag, "SourceBlocked");
      assert.include(unexpected.message, "unexpected file list");

      const html = new TextEncoder().encode("<html>");
      const page = yield* Effect.flip(setup(listing(universal), html, html).source.fetch(request));

      assert.strictEqual(page._tag, "SourceBlocked");
      assert.include(page.message, "not an APK archive");
    }),
  );
});
