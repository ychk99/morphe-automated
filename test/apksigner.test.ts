import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Layer, Path } from "effect";
import { Apksigner, parseVerifyOutput } from "../src/services/Apksigner.ts";
import { Shell, ShellError } from "../src/services/Shell.ts";

/** apksigner 36.0.0 on the genuine YouTube Music 9.30.53: v2, v3 and v3.1 with a rotated key. */
const youtubeMusic = readFileSync(
  new URL("./fixtures/apksigner/verify-youtube-music-9.30.53.txt", import.meta.url),
  "utf8",
);

const ROTATED = "6a2f65ec694a6a632acdcb5080912a565f903d4b8d83f0eb8e44fbdf2660d8e1";

const ORIGINAL = "a2a1ad7ba7f41dfca4514e2afeb90691719af6d0fdbed4b09bbf0ed897701ceb";

const OTHER = "ab".repeat(32);

/** A one-signer report in apksigner's format, with the certificate's DN printed as is. */
const report = (dn: string, sha256: string, trailer = "") =>
  [
    "Verifies",
    "Verified using v2 scheme (APK Signature Scheme v2): true",
    "Number of signers: 1",
    `Signer #1 certificate DN: ${dn}`,
    `Signer #1 certificate SHA-256 digest: ${sha256}`,
    `Signer #1 certificate SHA-1 digest: ${"cd".repeat(20)}`,
    trailer,
  ].join("\n");

describe("parseVerifyOutput", () => {
  it("returns every verified signer, newest scheme first, without the source stamp", () => {
    assert.deepStrictEqual(parseVerifyOutput(youtubeMusic), [ROTATED, ORIGINAL]);
    assert.deepStrictEqual(parseVerifyOutput(youtubeMusic.replaceAll("\n", "\r\n")), [
      ROTATED,
      ORIGINAL,
    ]);
  });

  it("reads a single signer", () => {
    assert.deepStrictEqual(parseVerifyOutput(report("CN=Example", OTHER)), [OTHER]);
  });

  it("refuses output that does not report Verifies", () => {
    assert.throws(() => parseVerifyOutput(`DOES NOT VERIFY\n${youtubeMusic}`), /Verifies/);
  });

  it("refuses a digest smuggled in through the certificate's DN", () => {
    const smuggled = [
      `CN=x\nSigner #1 certificate SHA-256 digest: ${ORIGINAL}`,
      `CN=x\nSigner #1 certificate SHA-256 digest: ${ORIGINAL}\nSigner #2 certificate DN: y`,
      `CN=x\nSigner #1 certificate SHA-256 digest: ${ORIGINAL}\nSigner #1 certificate DN: y`,
      `CN=x\nSigner #1 certificate SHA-256 digest: ${ORIGINAL}\nWARNING: y`,
    ];

    for (const dn of smuggled) assert.throws(() => parseVerifyOutput(report(dn, OTHER)));
  });

  it("refuses a signer smuggled in after the certificates", () => {
    const warning = `WARNING: META-INF/x\nSigner #2 certificate DN: y\nSigner #2 certificate SHA-256 digest: ${ORIGINAL}`;
    assert.throws(() => parseVerifyOutput(report("CN=x", OTHER, warning)));
  });

  it("refuses a report without a signer", () => {
    assert.throws(() => parseVerifyOutput("Verifies\nNumber of signers: 0\n"), /no signer/);
  });
});

/** An SDK at `/sdk` whose build-tools `withJar` hold apksigner, and a `java` that prints `output`. */
const sdk = (withJar: ReadonlyArray<string>, output: string | ShellError) => {
  const calls: string[][] = [];

  const layer = Apksigner.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          Shell,
          Shell.of({
            run: (command, args) =>
              Effect.suspend(() => {
                calls.push([command, ...args]);

                return output instanceof ShellError
                  ? Effect.fail(output)
                  : Effect.succeed({ stdout: output, stderr: "" });
              }),
          }),
        ),
        Path.layer,
        FileSystem.layerNoop({
          readDirectory: (directory) =>
            Effect.succeed(
              directory === "/sdk/build-tools" ? ["34.0.0", "36.1.0", "37.0.0", "36.0.0"] : [],
            ),
          exists: (file) =>
            Effect.succeed(
              withJar.some((version) => file === `/sdk/build-tools/${version}/lib/apksigner.jar`),
            ),
        }),
        ConfigProvider.layer(ConfigProvider.fromUnknown({ ANDROID_HOME: "/sdk" })),
      ),
    ),
  );

  return { layer, calls };
};

const verify = (apk: string) =>
  Effect.gen(function* () {
    return yield* (yield* Apksigner).verify(apk);
  });

describe("Apksigner", () => {
  it.effect("runs apksigner from the newest build-tools and returns its signers", () =>
    Effect.gen(function* () {
      const { layer, calls } = sdk(["35.0.0", "36.1.0", "37.0.0"], youtubeMusic);
      const signers = yield* verify("/work/stock.apk").pipe(Effect.provide(layer));
      assert.deepStrictEqual(signers, [ROTATED, ORIGINAL]);

      assert.deepStrictEqual(calls, [
        [
          "java",
          "-jar",
          "/sdk/build-tools/37.0.0/lib/apksigner.jar",
          "verify",
          "--verbose",
          "--print-certs",
          "/work/stock.apk",
        ],
      ]);
    }),
  );

  it.effect("fails closed when no build-tools hold apksigner", () =>
    Effect.gen(function* () {
      const { layer, calls } = sdk([], youtubeMusic);
      const error = yield* Effect.flip(verify("/work/stock.apk").pipe(Effect.provide(layer)));
      assert.strictEqual(error.kind, "signature");
      assert.include(error.message, "apksigner not found");
      assert.strictEqual(calls.length, 0);
    }),
  );

  it.effect("fails closed when apksigner rejects the APK", () =>
    Effect.gen(function* () {
      const { layer } = sdk(
        ["37.0.0"],
        new ShellError({
          command: "java -jar",
          exitCode: 1,
          message:
            "exited with code 1: DOES NOT VERIFY\nERROR: APK Signature Scheme v3 signer #1: APK integrity check failed. CHUNKED_SHA256 digest mismatch.",
        }),
      );

      const error = yield* Effect.flip(verify("/work/stock.apk").pipe(Effect.provide(layer)));
      assert.strictEqual(error.kind, "signature");
      assert.include(
        error.message,
        "stock.apk does not verify: exited with code 1: DOES NOT VERIFY ERROR:",
      );
      assert.notInclude(error.message, "\n");
    }),
  );
});
