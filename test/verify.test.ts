import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import type { ApkFile } from "../src/apk/source.ts";
import { verifyStockApk } from "../src/apk/verify.ts";
import { VerificationError } from "../src/domain/errors.ts";
import { Apksigner } from "../src/services/Apksigner.ts";
import { zip } from "./helpers/zip.ts";

const ORIGINAL = "a2".repeat(32);

const ROTATED = "6a".repeat(32);

const OTHER = "00".repeat(32);

/** What apksigner reports for a file, by the file's first byte; other files do not verify. */
const SIGNERS = new Map<number, ReadonlyArray<string>>([
  [1, [ROTATED, ORIGINAL]],
  [2, [OTHER]],
  [3, [ORIGINAL]],
]);

/** A file system holding `files`, and an apksigner that records what it checked. */
const setup = (files: Map<string, Uint8Array>) => {
  const checked: string[] = [];

  const layer = Layer.mergeAll(
    Path.layer,
    FileSystem.layerNoop({
      readFile: (path) => Effect.succeed(files.get(path) ?? new Uint8Array(0)),
      writeFile: (path, data) =>
        Effect.sync(() => {
          files.set(path, data);
        }),
      makeTempDirectoryScoped: () => Effect.succeed("/tmp/bundle"),
    }),
    Layer.succeed(
      Apksigner,
      Apksigner.of({
        verify: (path) =>
          Effect.suspend(() => {
            checked.push(path);
            const signers = SIGNERS.get(files.get(path)?.[0] ?? 0);

            return signers === undefined
              ? Effect.fail(
                  new VerificationError({ kind: "signature", message: `${path} does not verify` }),
                )
              : Effect.succeed(signers);
          }),
      }),
    ),
  );

  return { layer, checked };
};

const file = (kind: ApkFile["kind"]): ApkFile => ({
  source: "apkpure",
  kind,
  path: "/work/stock",
  sha256: "aa",
  size: 1,
});

const apk = (mark: number) => setup(new Map([["/work/stock", Uint8Array.of(mark, 0, 0)]]));

const bundle = (...marks: ReadonlyArray<number>) =>
  setup(
    new Map([
      [
        "/work/stock",
        zip([
          { name: "info.json", data: Uint8Array.of(123) },
          ...marks.map((mark, index) => ({
            name: index === 0 ? "base.apk" : `split_config.${index}.apk`,
            data: Uint8Array.of(mark, 7, 7, 7),
            deflate: index % 2 === 1,
          })),
        ]),
      ],
    ]),
  );

describe("verifyStockApk", () => {
  it.effect("accepts an APK verified with a known certificate, the first one listed", () =>
    Effect.gen(function* () {
      const { layer, checked } = apk(1);

      const result = yield* verifyStockApk(file("apk"), [ORIGINAL.toUpperCase(), ROTATED]).pipe(
        Effect.provide(layer),
      );

      assert.deepStrictEqual(result, { certSha256: ORIGINAL, verified: true });
      assert.deepStrictEqual(checked, ["/work/stock"]);
    }),
  );

  it.effect("rejects an APK that does not verify, whatever certificate it carries", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        verifyStockApk(file("apk"), [ORIGINAL]).pipe(Effect.provide(apk(9).layer)),
      );

      assert.strictEqual(error.kind, "signature");
    }),
  );

  it.effect("rejects an APK verified with someone else's certificate", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        verifyStockApk(file("apk"), [ORIGINAL]).pipe(Effect.provide(apk(2).layer)),
      );

      assert.strictEqual(error.kind, "certificate");
      assert.include(error.message, OTHER);
    }),
  );

  it.effect("still verifies, but cannot vouch for, an APK when no fingerprints are known", () =>
    Effect.gen(function* () {
      const result = yield* verifyStockApk(file("apk"), []).pipe(Effect.provide(apk(3).layer));
      assert.deepStrictEqual(result, { certSha256: ORIGINAL, verified: false });

      const error = yield* Effect.flip(
        verifyStockApk(file("apk"), []).pipe(Effect.provide(apk(9).layer)),
      );

      assert.strictEqual(error.kind, "signature");
    }),
  );

  it.effect("verifies the base and every split of a bundle before anything is merged", () =>
    Effect.gen(function* () {
      const { layer, checked } = bundle(1, 3, 1);

      const result = yield* verifyStockApk(file("bundle"), [ROTATED, ORIGINAL]).pipe(
        Effect.provide(layer),
      );

      // ROTATED is listed first, but only ORIGINAL signed every APK of the bundle.
      assert.deepStrictEqual(result, { certSha256: ORIGINAL, verified: true });

      assert.deepStrictEqual(checked, [
        "/tmp/bundle/part-0.apk",
        "/tmp/bundle/part-1.apk",
        "/tmp/bundle/part-2.apk",
      ]);
    }),
  );

  it.effect("rejects a bundle when one split does not verify", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        verifyStockApk(file("bundle"), [ORIGINAL]).pipe(Effect.provide(bundle(1, 9).layer)),
      );

      assert.strictEqual(error.kind, "signature");
      assert.include(error.message, "split_config.1.apk");
    }),
  );

  it.effect("rejects a bundle whose APKs share no known certificate", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        verifyStockApk(file("bundle"), [ORIGINAL]).pipe(Effect.provide(bundle(1, 2).layer)),
      );

      assert.strictEqual(error.kind, "certificate");
    }),
  );

  it.effect("turns an unreadable bundle into a verification error", () =>
    Effect.gen(function* () {
      const { layer } = setup(
        new Map([["/work/stock", new TextEncoder().encode("<html>blocked</html>")]]),
      );

      const error = yield* Effect.flip(
        verifyStockApk(file("bundle"), [ORIGINAL]).pipe(Effect.provide(layer)),
      );

      assert.strictEqual(error._tag, "VerificationError");
    }),
  );
});
