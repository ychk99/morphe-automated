import { Effect, FileSystem, Path } from "effect";
import { VerificationError } from "../domain/errors.ts";
import { Apksigner } from "../services/Apksigner.ts";
import { bundleApks } from "./signature.ts";
import type { ApkFile } from "./source.ts";

export interface StockVerification {
  /** SHA-256 of a certificate whose signature over the downloaded app verified. */
  readonly certSha256: string;
  /** True when it matched a known-good fingerprint; false when there was nothing to compare against. */
  readonly verified: boolean;
}

const asVerificationError = (cause: unknown) =>
  cause instanceof VerificationError
    ? cause
    : new VerificationError({ kind: "signature", message: String(cause) });

/**
 * The verified signers of each APK: the file itself, or every APK inside a bundle, each written to
 * a private temporary folder under a name of our own. A bundle is checked here, before the CLI
 * merges it; a merged file never is.
 */
const signersOf = Effect.fn("signersOf")(function* (apk: ApkFile) {
  const apksigner = yield* Apksigner;

  if (apk.kind === "apk") return [yield* apksigner.verify(apk.path)];

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const bytes = yield* fs.readFile(apk.path);
      const parts = yield* Effect.try({ try: () => bundleApks(bytes), catch: asVerificationError });
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "morphe-automated-bundle-" });
      const signers: Array<ReadonlyArray<string>> = [];

      for (const [index, part] of parts.entries()) {
        const file = path.join(directory, `part-${index}.apk`);
        yield* fs.writeFile(file, part.data);

        const verified = yield* apksigner.verify(file).pipe(
          Effect.mapError(
            (error) =>
              new VerificationError({
                kind: error.kind,
                message: `${JSON.stringify(part.name)}: ${error.message}`,
              }),
          ),
        );

        signers.push(verified);
      }

      return signers;
    }),
  ).pipe(
    Effect.mapError((error) =>
      error instanceof VerificationError ? error : asVerificationError(error.message),
    ),
  );
});

/**
 * Check that a downloaded stock APK verifies (apksigner: its contents and signatures) and that a
 * certificate it verified with is the original publisher's. A bundle passes only when every APK in
 * it verifies and all of them share that certificate. With no known fingerprints (some patch lists
 * omit them) the signature is still verified, but the certificate cannot be vouched for.
 */
export const verifyStockApk = Effect.fn("verifyStockApk")(function* (
  apk: ApkFile,
  expected: ReadonlyArray<string>,
) {
  const [first = [], ...rest] = yield* signersOf(apk);

  const shared = first.filter((certificate) =>
    rest.every((signers) => signers.includes(certificate)),
  );

  const known = expected.map((fingerprint) => fingerprint.toLowerCase());

  if (known.length === 0) {
    const certSha256 = shared[0];

    if (certSha256 === undefined) {
      return yield* new VerificationError({
        kind: "certificate",
        message: `the APKs in the ${apk.source} bundle have no signer in common`,
      });
    }

    return { certSha256, verified: false } satisfies StockVerification;
  }

  const certSha256 = known.find((fingerprint) => shared.includes(fingerprint));

  if (certSha256 === undefined) {
    const found = [...new Set([first, ...rest].flat())];

    return yield* new VerificationError({
      kind: "certificate",
      message: `${apk.source} APK is signed by ${found.join(", ")}, which is not one of the original publisher's certificates (${known.join(", ")})`,
    });
  }

  return { certSha256, verified: true } satisfies StockVerification;
});
