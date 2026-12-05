import { assert, describe, it } from "@effect/vitest";
import { Effect, Match } from "effect";
import { ApkNotFound, SourceBlocked, VerificationError } from "../src/domain/errors.ts";
import {
  fetchApk,
  fetchNewestApk,
  type ApkFile,
  type ApkRequest,
  type ApkSource,
} from "../src/apk/source.ts";

const request: ApkRequest = {
  packageName: "com.example",
  version: "1.0.0",
  arch: "arm64-v8a",
  apkFileType: null,
  download: {},
  destination: "/tmp/x",
};

const file: ApkFile = { source: "good", kind: "apk", path: "/tmp/x.apk", sha256: "aa", size: 1 };

const source = (name: string, outcome: "ok" | "blocked" | "missing" | "invalid"): ApkSource => ({
  name,
  fetch: () =>
    Match.value(outcome).pipe(
      Match.when("ok", () => Effect.succeed({ ...file, source: name })),
      Match.when("blocked", () =>
        Effect.fail(new SourceBlocked({ source: name, message: "cloudflare" })),
      ),
      Match.when("missing", () =>
        Effect.fail(new ApkNotFound({ source: name, message: "no such version" })),
      ),
      Match.when("invalid", () =>
        Effect.fail(new VerificationError({ kind: "digest", message: "bad digest" })),
      ),
      Match.exhaustive,
    ),
});

describe("fetchApk", () => {
  it.effect("falls through blocked and empty sources to the first that works", () =>
    Effect.gen(function* () {
      const result = yield* fetchApk(
        [source("a", "blocked"), source("b", "missing"), source("c", "ok")],
        request,
      );

      assert.strictEqual(result.source, "c");
    }),
  );

  it.effect("stops at the first success", () =>
    Effect.gen(function* () {
      const result = yield* fetchApk([source("a", "ok"), source("b", "ok")], request);
      assert.strictEqual(result.source, "a");
    }),
  );

  it.effect("explains every failure when nothing works", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        fetchApk([source("a", "blocked"), source("b", "missing")], request),
      );

      assert.strictEqual(error._tag, "ApkNotFound");
      assert.include(error.message, "a: cloudflare");
      assert.include(error.message, "b: no such version");
    }),
  );

  it.effect("stops instead of falling through when a source fails verification", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        fetchApk([source("a", "invalid"), source("b", "ok")], request),
      );

      assert.strictEqual(error._tag, "VerificationError");
    }),
  );

  it.effect("fails clearly with no sources", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(fetchApk([], request));
      assert.include(error.message, "no sources configured");
    }),
  );
});

describe("fetchNewestApk", () => {
  /** A source that has only the versions in `have`, and records every version asked for. */
  const versioned = (have: ReadonlyArray<string>, asked: string[]): ApkSource => ({
    name: "a",
    fetch: (wanted) =>
      Effect.suspend(() => {
        asked.push(wanted.version);

        return have.includes(wanted.version)
          ? Effect.succeed({ ...file, source: "a" })
          : Effect.fail(new ApkNotFound({ source: "a", message: `no ${wanted.version}` }));
      }),
  });

  const never = () => false;

  it.effect("takes the newest version a source has", () =>
    Effect.gen(function* () {
      const asked: string[] = [];

      const search = yield* fetchNewestApk(
        [versioned(["1.5.0", "1.0.0"], asked)],
        request,
        ["2.0.0", "1.5.0", "1.0.0"],
        never,
      );

      assert.strictEqual(search.found?.version, "1.5.0");
      assert.strictEqual(search.found?.file.source, "a");
      assert.isUndefined(search.stoppedAt);
      assert.deepStrictEqual(search.unavailable, ["com.example 2.0.0 unavailable (a: no 2.0.0)"]);
      assert.deepStrictEqual(asked, ["2.0.0", "1.5.0"]);
    }),
  );

  it.effect("stops before downloading a version whose build is published already", () =>
    Effect.gen(function* () {
      const asked: string[] = [];

      const search = yield* fetchNewestApk(
        [versioned(["1.5.0"], asked)],
        request,
        ["2.0.0", "1.5.0"],
        (version) => version === "1.5.0",
      );

      assert.isUndefined(search.found);
      assert.strictEqual(search.stoppedAt, "1.5.0");
      assert.strictEqual(search.unavailable.length, 1);
      assert.deepStrictEqual(asked, ["2.0.0"]);
    }),
  );

  it.effect("explains every version when none can be downloaded", () =>
    Effect.gen(function* () {
      const search = yield* fetchNewestApk([versioned([], [])], request, ["2.0.0", "1.5.0"], never);

      assert.isUndefined(search.found);
      assert.isUndefined(search.stoppedAt);

      assert.deepStrictEqual(search.unavailable, [
        "com.example 2.0.0 unavailable (a: no 2.0.0)",
        "com.example 1.5.0 unavailable (a: no 1.5.0)",
      ]);
    }),
  );

  it.effect("stops at a verification failure instead of trying an older version", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        fetchNewestApk([source("a", "invalid")], request, ["2.0.0", "1.5.0"], never),
      );

      assert.strictEqual(error._tag, "VerificationError");
    }),
  );
});
