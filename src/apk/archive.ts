import { Effect, Schema, type FileSystem } from "effect";
import { ApkNotFound, SourceBlocked, type WebError } from "../domain/errors.ts";
import { looksLikeZip, type WebClient } from "../services/Web.ts";
import { apkManifest } from "./manifest.ts";
import { nativeAbis } from "./signature.ts";
import type { ApkFile, ApkRequest, ApkSource } from "./source.ts";

const NAME = "archive.org";

/**
 * j-hc's mirror of stock APKs on the Internet Archive, which his revanced-magisk-module builds
 * download from. It holds the YouTube and YouTube Music versions the Morphe patches target, and the
 * Internet Archive answers GitHub's runners, where APKMirror's download links are refused.
 */
const ITEM = "jhc-apks";

const FILES_URL = `https://archive.org/metadata/${ITEM}/files`;

const DOWNLOAD_URL = `https://archive.org/download/${ITEM}/`;

const FileList = Schema.Struct({
  result: Schema.Array(Schema.Struct({ name: Schema.String })),
});

/** How the mirror names an architecture: `arm-v7a` for armeabi-v7a, the ABI itself otherwise. */
const archLabel = (arch: string) => (arch === "armeabi-v7a" ? "arm-v7a" : arch);

/**
 * The mirror's plain APKs of one version, in the order to look for them: the configured
 * architecture's, then the universal one, as in `apks/<package>/<package>-<version>-all.apk`.
 */
export const mirrorPaths = (
  packageName: string,
  version: string,
  arch: string,
): ReadonlyArray<string> =>
  [archLabel(arch), "all"].map(
    (label) => `apks/${packageName}/${packageName}-${version}-${label}.apk`,
  );

const blocked = (message: string) => new SourceBlocked({ source: NAME, message });

const notFound = (message: string) => new ApkNotFound({ source: NAME, message });

const fromWeb = (error: WebError) =>
  error.status === 404
    ? notFound(`${error.url}: not found`)
    : blocked(`${error.url}: ${error.message}`);

/**
 * The Internet Archive mirror. Only plain APKs are taken, and only when the manifest inside names the
 * package and version the file name promises: anyone can upload there, and a genuine APK of another
 * version would pass the signature check. The caller still checks the signing certificate against
 * `signatures`, the original publisher's, as for every source; with none known the mirror is not
 * used at all, since nothing could then vouch for its files.
 */
export const archiveSource = (
  web: WebClient,
  fs: FileSystem.FileSystem,
  signatures: ReadonlyArray<string>,
): ApkSource => {
  const fetch = Effect.fn("archive.fetch")(function* (request: ApkRequest) {
    if (signatures.length === 0) {
      return yield* notFound("not used: no known signing certificate to check its files against");
    }

    const listing = yield* web.json(FILES_URL).pipe(
      Effect.mapError(fromWeb),
      Effect.flatMap((json) =>
        Schema.decodeUnknownEffect(FileList)(json).pipe(
          Effect.mapError((error) => blocked(`unexpected file list: ${error.message}`)),
        ),
      ),
    );

    const names = new Set(listing.result.map((file) => file.name));

    const path = mirrorPaths(request.packageName, request.version, request.arch).find((name) =>
      names.has(name),
    );

    if (path === undefined) return yield* notFound(`${request.version} not in the mirror`);

    const destination = `${request.destination}.apk`;

    const downloaded = yield* web
      .download(`${DOWNLOAD_URL}${path}`, destination)
      .pipe(Effect.mapError(fromWeb));

    if (!looksLikeZip(downloaded.head)) {
      return yield* blocked(`${path}: the download was not an APK archive`);
    }

    const bytes = yield* fs
      .readFile(destination)
      .pipe(Effect.mapError((error) => blocked(`${destination}: ${error.message}`)));

    const contents = yield* Effect.try({
      try: () => ({ manifest: apkManifest(bytes), abis: nativeAbis(bytes) }),
      catch: (cause) => blocked(`${path}: not a readable APK: ${String(cause)}`),
    });

    const { packageName, versionName } = contents.manifest;

    if (packageName !== request.packageName || versionName !== request.version) {
      return yield* notFound(
        `${path} holds ${packageName ?? "an unnamed package"} ${versionName ?? "of no version"}`,
      );
    }

    if (contents.abis.length > 0 && !contents.abis.includes(request.arch)) {
      return yield* notFound(
        `${path} has ${contents.abis.join(", ")} libraries, not ${request.arch}`,
      );
    }

    return {
      source: NAME,
      kind: "apk",
      path: destination,
      sha256: downloaded.sha256,
      size: downloaded.size,
    } satisfies ApkFile;
  });

  return { name: NAME, fetch };
};
