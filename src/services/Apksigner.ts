import { Config, Context, Effect, FileSystem, Layer, Option, Path } from "effect";
import { VerificationError } from "../domain/errors.ts";
import { newest } from "../domain/version.ts";
import { Shell } from "./Shell.ts";

const fail = (message: string) => new VerificationError({ kind: "signature", message });

/** apksigner's lines start with a label: `Signer #1`, `Signer (minSdkVersion=33, ...)` or the stamp's. */
const DN_LINE = /^(.+?) certificate DN: /;

const SHA256_LINE = /^(.+) certificate SHA-256 digest: (.*)$/;

/** Google Play's record of where the APK came from; it does not sign the app. */
const SOURCE_STAMP = "Source Stamp Signer";

/**
 * The SHA-256 of each signer certificate in `apksigner verify --verbose --print-certs` output, in
 * apksigner's order, without the source stamp. A signer picks its certificate's DN and apksigner
 * prints control characters in it as they are, so a DN can smuggle in lines. The output is refused
 * unless every block starts with its DN line, no label repeats, each block has exactly one SHA-256
 * line with its own label, and no certificate line follows the end of the blocks.
 */
export const parseVerifyOutput = (stdout: string): ReadonlyArray<string> => {
  const lines = stdout.split("\n").map((line) => line.replace(/\r$/, ""));

  if (lines[0] !== "Verifies") throw fail("apksigner did not report Verifies");

  const labels = new Set<string>();
  const signers: string[] = [];
  let label: string | undefined;
  let digest: string | undefined;
  let ended = false;

  for (const line of lines) {
    const dn = DN_LINE.exec(line)?.[1];
    const sha256 = SHA256_LINE.exec(line);

    if (dn !== undefined) {
      if (ended || labels.has(dn) || (label !== undefined && digest === undefined)) {
        throw fail("unexpected certificate block in apksigner output");
      }

      labels.add(dn);
      label = dn;
      digest = undefined;
    } else if (sha256 !== null) {
      const value = sha256[2] ?? "";

      if (ended || sha256[1] !== label || digest !== undefined || !/^[0-9a-f]{64}$/.test(value)) {
        throw fail("unexpected certificate digest in apksigner output");
      }

      digest = value;

      if (label !== SOURCE_STAMP) signers.push(value);
    } else if (label !== undefined && !line.startsWith(`${label} `)) {
      ended = true;
    }
  }

  if (label !== undefined && digest === undefined) {
    throw fail("apksigner printed a certificate without its SHA-256 digest");
  }

  if (signers.length === 0) throw fail("apksigner reported no signer certificate");

  return signers;
};

/** One line, so a file's text cannot start lines of its own in the build log. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export interface ApksignerClient {
  /**
   * Verify `apk` as Android would on every version it supports (contents and signatures, v1 to
   * v3.1, key rotation included) and return the SHA-256 of each signer certificate that verified.
   */
  readonly verify: (apk: string) => Effect.Effect<ReadonlyArray<string>, VerificationError>;
}

/**
 * apksigner from the newest Android SDK build-tools under `$ANDROID_HOME` or `$ANDROID_SDK_ROOT`,
 * run with `java`. A missing tool fails the check like a bad signature does.
 */
export class Apksigner extends Context.Service<Apksigner, ApksignerClient>()(
  "morphe-automated/Apksigner",
) {
  static readonly layer = Layer.effect(
    Apksigner,
    Effect.gen(function* () {
      const shell = yield* Shell;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const roots = [
        yield* Config.option(Config.String("ANDROID_HOME")).pipe(Effect.orDie),
        yield* Config.option(Config.String("ANDROID_SDK_ROOT")).pipe(Effect.orDie),
      ].flatMap(Option.toArray);

      // Looked up at each check, so commands that never verify an APK run without the SDK.
      const findJar = Effect.gen(function* () {
        const jars: Array<{ readonly version: string; readonly jar: string }> = [];

        for (const root of new Set(roots)) {
          const buildTools = path.join(root, "build-tools");

          const versions = yield* fs
            .readDirectory(buildTools)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

          for (const version of versions) {
            const jar = path.join(buildTools, version, "lib", "apksigner.jar");

            if (yield* fs.exists(jar).pipe(Effect.orElseSucceed(() => false))) {
              jars.push({ version, jar });
            }
          }
        }

        const found = newest(jars, (candidate) => candidate.version);

        if (found === undefined) {
          return yield* fail(
            "apksigner not found: install the Android SDK build-tools and set ANDROID_HOME",
          );
        }

        return found.jar;
      });

      const verify = Effect.fn("Apksigner.verify")(function* (apk: string) {
        const jar = yield* findJar;

        const { stdout } = yield* shell
          .run("java", ["-jar", jar, "verify", "--verbose", "--print-certs", apk])
          .pipe(
            Effect.mapError((error) =>
              fail(`${path.basename(apk)} does not verify: ${oneLine(error.message)}`),
            ),
          );

        return yield* Effect.try({
          try: () => parseVerifyOutput(stdout),
          catch: (cause) => (cause instanceof VerificationError ? cause : fail(String(cause))),
        });
      });

      return Apksigner.of({ verify });
    }),
  );
}
