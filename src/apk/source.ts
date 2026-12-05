import { Effect, Predicate, Result } from "effect";
import type { AppConfig } from "../config/schema.ts";
import { ApkNotFound, type SourceBlocked, type VerificationError } from "../domain/errors.ts";
import type { VariantKind } from "./apkmirror-parse.ts";

export interface ApkRequest {
  readonly packageName: string;
  readonly version: string;
  readonly arch: string;
  /** From the patch list: `APK_REQUIRED` demands a plain APK. */
  readonly apkFileType: string | null;
  readonly download: AppConfig["download"];
  /** Where to put the file, without an extension. */
  readonly destination: string;
}

export interface ApkFile {
  readonly source: string;
  readonly kind: VariantKind;
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

/** What one source can fail with. `SourceBlocked`/`ApkNotFound` move on to the next source. */
export type ApkSourceError = SourceBlocked | ApkNotFound | VerificationError;

export interface ApkSource<R = never> {
  readonly name: string;
  readonly fetch: (request: ApkRequest) => Effect.Effect<ApkFile, ApkSourceError, R>;
}

/**
 * Try each source in order; a blocked or empty source just moves on to the next. A source that
 * downloaded something and failed verification stops the search: falling back would produce a
 * different artifact under the same fingerprint.
 */
export const fetchApk = Effect.fn("fetchApk")(function* (
  sources: ReadonlyArray<ApkSource>,
  request: ApkRequest,
) {
  const failures: string[] = [];

  for (const source of sources) {
    const result = yield* Effect.result(source.fetch(request));

    if (Result.isSuccess(result)) return result.success;

    if (Predicate.isTagged(result.failure, "VerificationError")) return yield* result.failure;

    yield* Effect.logWarning(`${source.name}: ${result.failure.message}`);
    failures.push(`${source.name}: ${result.failure.message}`);
  }

  return yield* new ApkNotFound({
    source: "all",
    message: `${request.packageName} ${request.version} unavailable (${failures.join("; ") || "no sources configured"})`,
  });
});

/** Where `fetchNewestApk` ended. */
export interface VersionSearch {
  /** The newest version a source supplied, with its file; undefined when none was downloaded. */
  readonly found: { readonly version: string; readonly file: ApkFile } | undefined;
  /** The version the search stopped at without downloading it, because `stopAt` said so. */
  readonly stoppedAt: string | undefined;
  /** Why each newer version could not be had: one `fetchApk` message per version, newest first. */
  readonly unavailable: ReadonlyArray<string>;
}

/**
 * Try `versions` in order (newest first) until a source supplies one. A version no source has moves
 * on to the next; `stopAt` ends the search before a version is downloaded (the build publishes
 * nothing for it); a verification failure stops everything, as in `fetchApk`.
 */
export const fetchNewestApk = Effect.fn("fetchNewestApk")(function* (
  sources: ReadonlyArray<ApkSource>,
  request: Omit<ApkRequest, "version">,
  versions: ReadonlyArray<string>,
  stopAt: (version: string) => boolean,
) {
  const unavailable: string[] = [];

  for (const version of versions) {
    if (stopAt(version)) {
      return { found: undefined, stoppedAt: version, unavailable } satisfies VersionSearch;
    }

    yield* Effect.logInfo(`fetching ${request.packageName} ${version}`);
    const result = yield* Effect.result(fetchApk(sources, { ...request, version }));

    if (Result.isSuccess(result)) {
      return {
        found: { version, file: result.success },
        stoppedAt: undefined,
        unavailable,
      } satisfies VersionSearch;
    }

    if (Predicate.isTagged(result.failure, "VerificationError")) return yield* result.failure;

    yield* Effect.logWarning(result.failure.message);
    unavailable.push(result.failure.message);
  }

  return { found: undefined, stoppedAt: undefined, unavailable } satisfies VersionSearch;
});
