import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { WebError } from "../src/domain/errors.ts";
import {
  apkPureSource,
  parseVersionList,
  plainApksFor,
  versionCodeAbi,
  wireFields,
} from "../src/apk/apkpure.ts";
import { nativeAbis } from "../src/apk/signature.ts";
import type { ApkRequest } from "../src/apk/source.ts";
import type { WebClient } from "../src/services/Web.ts";
import { concat, zip } from "./helpers/zip.ts";

const encoder = new TextEncoder();

const varint = (value: number): Uint8Array => {
  const bytes: number[] = [];
  let rest = value;

  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }

  bytes.push(rest);

  return Uint8Array.from(bytes);
};

/** A length-delimited protobuf field: a nested message or raw bytes. */
const field = (number: number, payload: Uint8Array): Uint8Array =>
  concat(varint(number * 8 + 2), varint(payload.length), payload);

/** A string protobuf field. */
const text = (number: number, value: string) => field(number, encoder.encode(value));

/** A varint protobuf field, as APKPure mixes counters in with the strings. */
const number = (fieldNumber: number, value: number) =>
  concat(varint(fieldNumber * 8), varint(value));

const packageName = "com.example.music";

const link = (type: string, code: string) =>
  `https://download.pureapk.com/b/${type}/${code}?_fn=x&k=signed`;

/** One version-list item, wrapped the way the live answer wraps it (item > 3 > 2 > entry). */
const item = (version: string, code: string, type: string) =>
  field(
    2,
    concat(
      text(1, "version_list"),
      field(
        3,
        field(
          2,
          concat(
            text(1, "Example Music"),
            text(4, packageName),
            text(5, code),
            text(6, version),
            number(15, 1),
            field(
              24,
              concat(
                text(1, "2026-12-05"),
                number(4, 1234),
                text(8, type),
                text(9, link(type, code)),
              ),
            ),
            text(31, "Music & Audio"),
          ),
        ),
      ),
    ),
  );

const answer = (...items: ReadonlyArray<Uint8Array>) =>
  field(1, field(7, concat(text(1, "ok"), ...items)));

const apkWith = (names: ReadonlyArray<string>) =>
  zip(names.map((name) => ({ name, data: encoder.encode("x") })));

const request: ApkRequest = {
  packageName,
  version: "9.30.53",
  arch: "arm64-v8a",
  apkFileType: "APK_REQUIRED",
  download: {},
  destination: "/tmp/work/stock",
};

const zipHead = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

/** A fake client and file system: the version list, and the APK behind each download link. */
const setupLinks = (listing: Uint8Array, apkAt: (url: string) => Uint8Array) => {
  const downloads: string[] = [];

  const web: WebClient = {
    text: () => Effect.die("unused"),
    json: () => Effect.die("unused"),
    download: (url) =>
      Effect.sync(() => {
        downloads.push(url);

        return { sha256: "aa", size: 1, head: zipHead };
      }),
  };

  // Every APK lands at the same path, so reading it back gives the file of the latest link.
  const fs = FileSystem.makeNoop({
    readFile: (path) =>
      Effect.sync(() => (path.endsWith(".pb") ? listing : apkAt(downloads.at(-1) ?? ""))),
  });

  return { source: apkPureSource(web, fs), downloads };
};

/** A fake client and file system: the version list and APK the source "downloads". */
const setup = (listing: Uint8Array, apk: Uint8Array) => setupLinks(listing, () => apk);

describe("apkpure parsing", () => {
  it("reads every file entry, whatever wraps it", () => {
    const files = parseVersionList(
      answer(item("9.47.53", "94753240", "APK"), item("9.30.53", "93053240", "XAPK")),
    );

    assert.deepStrictEqual(
      files.map((file) => [file.version, file.versionCode, file.type]),
      [
        ["9.47.53", "94753240", "APK"],
        ["9.30.53", "93053240", "XAPK"],
      ],
    );

    assert.strictEqual(files[0]?.url, link("APK", "94753240"));
  });

  it("rejects bytes that are not a protobuf message", () => {
    assert.isUndefined(wireFields(Uint8Array.of(0x0a, 0x05, 0x61)));
    assert.deepStrictEqual(parseVersionList(encoder.encode("<html>Just a moment...</html>")), []);
  });

  it("lists the ABIs of an APK's native libraries", () => {
    assert.deepStrictEqual(
      nativeAbis(apkWith(["AndroidManifest.xml", "lib/arm64-v8a/libx.so", "lib/x86_64/libx.so"])),
      ["arm64-v8a", "x86_64"],
    );

    assert.deepStrictEqual(nativeAbis(apkWith(["AndroidManifest.xml", "classes.dex"])), []);
  });
});

describe("apkPureSource", () => {
  const listing = answer(
    item("9.30.53", "93053240", "XAPK"),
    item("9.30.53", "93053240", "APK"),
    item("9.20.53", "92053240", "XAPK"),
  );

  it.effect("downloads the plain APK of the wanted version", () =>
    Effect.gen(function* () {
      const { source, downloads } = setup(listing, apkWith(["lib/arm64-v8a/libx.so"]));
      const file = yield* source.fetch(request);

      assert.strictEqual(file.source, "apkpure");
      assert.strictEqual(file.kind, "apk");
      assert.strictEqual(file.path, "/tmp/work/stock.apk");
      assert.strictEqual(downloads.length, 2);
      assert.include(downloads[0] ?? "", "package_name=com.example.music");
      assert.strictEqual(downloads[1], link("APK", "93053240"));
    }),
  );

  it.effect("accepts an APK without native libraries", () =>
    Effect.gen(function* () {
      const { source } = setup(listing, apkWith(["classes.dex"]));
      const file = yield* source.fetch(request);

      assert.strictEqual(file.kind, "apk");
    }),
  );

  it.effect("reports a version it does not list as not found", () =>
    Effect.gen(function* () {
      const { source } = setup(listing, apkWith([]));
      const error = yield* Effect.flip(source.fetch({ ...request, version: "9.15.51" }));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "9.15.51 not in the version list");
    }),
  );

  it.effect("skips a version offered only as an XAPK bundle", () =>
    Effect.gen(function* () {
      const { source, downloads } = setup(listing, apkWith([]));
      const error = yield* Effect.flip(source.fetch({ ...request, version: "9.20.53" }));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "only as XAPK");
      assert.strictEqual(downloads.length, 1);
    }),
  );

  it.effect("skips an APK built for another architecture", () =>
    Effect.gen(function* () {
      const { source } = setup(listing, apkWith(["lib/armeabi-v7a/libx.so"]));
      const error = yield* Effect.flip(source.fetch(request));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "armeabi-v7a libraries, not arm64-v8a");
    }),
  );

  it.effect("keeps the signed part of a failed download link out of the message", () =>
    Effect.gen(function* () {
      const failing: WebClient = {
        text: () => Effect.die("unused"),
        json: () => Effect.die("unused"),
        download: (url) =>
          url.includes("pureapk.com/b/")
            ? Effect.fail(
                new WebError({ url, message: `Transport error (GET ${url})`, status: undefined }),
              )
            : Effect.succeed({ sha256: "aa", size: 1, head: zipHead }),
      };

      const fs = FileSystem.makeNoop({ readFile: () => Effect.succeed(listing) });
      const error = yield* Effect.flip(apkPureSource(failing, fs).fetch(request));

      assert.strictEqual(error._tag, "SourceBlocked");
      assert.include(error.message, "https://download.pureapk.com/b/APK/93053240");
      assert.notInclude(error.message, "signed");
    }),
  );

  it.effect("treats an empty or unreadable answer as blocked", () =>
    Effect.gen(function* () {
      const { source } = setup(new Uint8Array(0), apkWith([]));
      const error = yield* Effect.flip(source.fetch(request));

      assert.strictEqual(error._tag, "SourceBlocked");
    }),
  );
});

describe("apkPureSource with one APK per architecture", () => {
  const version = "9.35.54";
  const arm64 = apkWith(["lib/arm64-v8a/libx.so"]);
  const arm32 = apkWith(["lib/armeabi-v7a/libx.so"]);

  /** The arm64-v8a build behind the plain APK links of `codes`, the armeabi-v7a build elsewhere. */
  const arm64At =
    (...codes: ReadonlyArray<string>) =>
    (url: string) =>
      codes.some((code) => url === link("APK", code)) ? arm64 : arm32;

  it("orders plain APKs by the architecture their version code suggests", () => {
    assert.strictEqual(versionCodeAbi("93554240"), "arm64-v8a");
    assert.strictEqual(versionCodeAbi("93554230"), "armeabi-v7a");
    assert.isUndefined(versionCodeAbi("1234"));

    const files = parseVersionList(
      answer(
        item(version, "93554230", "APK"),
        item(version, "93554240", "XAPK"),
        item(version, "93554201", "APK"),
        item(version, "93554240", "APK"),
      ),
    );

    const codes = (arch: string) => plainApksFor(files, arch).map((file) => file.versionCode);

    assert.deepStrictEqual(codes("arm64-v8a"), ["93554240", "93554201", "93554230"]);
    assert.deepStrictEqual(codes("armeabi-v7a"), ["93554230", "93554201", "93554240"]);
  });

  it.effect("downloads the APK whose version code suggests the wanted architecture first", () =>
    Effect.gen(function* () {
      const listing = answer(
        item(version, "93554240", "XAPK"),
        item(version, "93554230", "APK"),
        item(version, "93554240", "APK"),
      );

      const { source, downloads } = setupLinks(listing, arm64At("93554240"));
      const file = yield* source.fetch({ ...request, version });

      assert.strictEqual(file.path, "/tmp/work/stock.apk");
      assert.deepStrictEqual(downloads.slice(1), [link("APK", "93554240")]);
    }),
  );

  it.effect("tries the next plain APK when the first has other libraries", () =>
    Effect.gen(function* () {
      // The version code points at the arm64-v8a build, but the file's libraries decide.
      const listing = answer(item(version, "93554240", "APK"), item(version, "93554230", "APK"));
      const { source, downloads } = setupLinks(listing, arm64At("93554230"));
      const file = yield* source.fetch({ ...request, version });

      assert.strictEqual(file.kind, "apk");

      assert.deepStrictEqual(downloads.slice(1), [
        link("APK", "93554240"),
        link("APK", "93554230"),
      ]);
    }),
  );

  it.effect("fails when no plain APK has the wanted libraries, and never takes an XAPK", () =>
    Effect.gen(function* () {
      const listing = answer(
        item(version, "93554240", "XAPK"),
        item(version, "93554230", "APK"),
        item(version, "93554201", "APK"),
      );

      const { source, downloads } = setupLinks(listing, arm64At());
      const error = yield* Effect.flip(source.fetch({ ...request, version }));

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "(version code 93554201) has armeabi-v7a libraries");
      assert.include(error.message, "(version code 93554230) has armeabi-v7a libraries");

      assert.deepStrictEqual(downloads.slice(1), [
        link("APK", "93554201"),
        link("APK", "93554230"),
      ]);
    }),
  );

  it.effect("keeps the signed part of every failed link out of the message", () =>
    Effect.gen(function* () {
      const listing = answer(item(version, "93554240", "APK"), item(version, "93554230", "APK"));

      const failing: WebClient = {
        text: () => Effect.die("unused"),
        json: () => Effect.die("unused"),
        download: (url) =>
          url === link("APK", "93554240")
            ? Effect.fail(
                new WebError({ url, message: `Transport error (GET ${url})`, status: undefined }),
              )
            : Effect.succeed({ sha256: "aa", size: 1, head: zipHead }),
      };

      const fs = FileSystem.makeNoop({
        readFile: (path) => Effect.succeed(path.endsWith(".pb") ? listing : arm32),
      });

      const error = yield* Effect.flip(apkPureSource(failing, fs).fetch({ ...request, version }));

      assert.strictEqual(error._tag, "SourceBlocked");
      assert.include(
        error.message,
        "version code 93554240: https://download.pureapk.com/b/APK/93554240",
      );
      assert.include(error.message, "(version code 93554230) has armeabi-v7a libraries");
      assert.notInclude(error.message, "signed");
      assert.notInclude(error.message, "?");
    }),
  );
});
