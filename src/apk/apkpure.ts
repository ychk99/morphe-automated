import { Effect, Predicate, Result, type FileSystem } from "effect";
import { ApkNotFound, SourceBlocked, type WebError } from "../domain/errors.ts";
import { looksLikeZip, type WebClient } from "../services/Web.ts";
import { nativeAbis } from "./signature.ts";
import type { ApkFile, ApkRequest, ApkSource } from "./source.ts";

const NAME = "apkpure";

/**
 * The version list APKPure's own Android app reads: protobuf, one entry per file, each with a signed
 * download link. Unlike APKMirror's and APKPure's web pages, it is not behind a Cloudflare challenge for
 * datacenter addresses, so it works from GitHub's runners.
 */
const VERSIONS_URL = "https://api.pureapk.com/m/v3/cms/app_version?hl=en-US&package_name=";

/** The app's identification headers. Without them the API answers with an empty message. */
const API_HEADERS = {
  "x-cv": "3172501",
  "x-sv": "29",
  "x-abis": "arm64-v8a,armeabi-v7a,armeabi,x86,x86_64",
  "x-gp": "1",
} as const;

/** Entries sit five messages deep today; the walk allows for some extra wrapping. */
const MAX_DEPTH = 10;

/** One field of a protobuf message. `payload` is set for length-delimited fields only. */
interface WireField {
  readonly number: number;
  readonly payload: Uint8Array | undefined;
}

/** One downloadable file in APKPure's version list. */
export interface ApkPureFile {
  readonly packageName: string;
  readonly versionCode: string;
  readonly version: string;
  /** `APK`, or `XAPK` for APKPure's own split-APK bundle. */
  readonly type: string;
  readonly url: string;
}

/** A protobuf varint at `start`: its value (exact up to 2^53, enough to skip any field) and where it ends. */
const readVarint = (bytes: Uint8Array, start: number): readonly [number, number] | undefined => {
  let value = 0;

  for (let index = start, shift = 0; index < bytes.length && shift < 70; index++, shift += 7) {
    const byte = bytes[index] ?? 0;
    value += (byte & 0x7f) * 2 ** shift;

    if (byte < 0x80) return [value, index + 1];
  }

  return undefined;
};

/** Fields of a protobuf message, or undefined when the bytes are not a well-formed message. */
export const wireFields = (bytes: Uint8Array): ReadonlyArray<WireField> | undefined => {
  const fields: WireField[] = [];
  let cursor = 0;

  while (cursor < bytes.length) {
    const key = readVarint(bytes, cursor);

    if (key === undefined) return undefined;

    const number = Math.floor(key[0] / 8);
    const wireType = key[0] % 8;

    if (number === 0) return undefined;

    if (wireType === 2) {
      const length = readVarint(bytes, key[1]);

      if (length === undefined || length[1] + length[0] > bytes.length) return undefined;

      fields.push({ number, payload: bytes.subarray(length[1], length[1] + length[0]) });
      cursor = length[1] + length[0];
      continue;
    }

    if (wireType === 0) {
      const value = readVarint(bytes, key[1]);

      if (value === undefined) return undefined;

      cursor = value[1];
    } else if (wireType === 1 || wireType === 5) {
      cursor = key[1] + (wireType === 1 ? 8 : 4);
    } else {
      return undefined;
    }

    if (cursor > bytes.length) return undefined;

    fields.push({ number, payload: undefined });
  }

  return fields;
};

const decoder = new TextDecoder();

const textField = (fields: ReadonlyArray<WireField>, number: number): string | undefined => {
  const payload = fields.find((field) => field.number === number)?.payload;

  return payload === undefined ? undefined : decoder.decode(payload);
};

/** The file entry a message describes: package (4), version code (5), name (6), file (24: type 8, link 9). */
const fileEntry = (message: ReadonlyArray<WireField>): ApkPureFile | undefined => {
  const packageName = textField(message, 4);
  const versionCode = textField(message, 5);
  const version = textField(message, 6);
  const filePayload = message.find((field) => field.number === 24)?.payload;

  if (!packageName || !versionCode || !version || filePayload === undefined) return undefined;

  const file = wireFields(filePayload);
  const type = file === undefined ? undefined : textField(file, 8);
  const url = file === undefined ? undefined : textField(file, 9);

  if (type === undefined || url === undefined || !url.startsWith("https://")) return undefined;

  return { packageName, versionCode, version, type, url };
};

/**
 * Every file entry in an `app_version` answer. Nested messages are found by walking every
 * length-delimited field, so a change in how APKPure wraps the entries does not break the lookup.
 */
export const parseVersionList = (bytes: Uint8Array): ReadonlyArray<ApkPureFile> => {
  const files: ApkPureFile[] = [];

  const visit = (message: ReadonlyArray<WireField>, depth: number): void => {
    const entry = fileEntry(message);

    if (entry !== undefined) {
      files.push(entry);

      return;
    }

    if (depth >= MAX_DEPTH) return;

    for (const field of message) {
      const nested =
        field.payload === undefined || field.payload.length === 0
          ? undefined
          : wireFields(field.payload);

      if (nested !== undefined) visit(nested, depth + 1);
    }
  };

  const root = wireFields(bytes);

  if (root !== undefined) visit(root, 0);

  return files;
};

/** Download links carry signed parameters; keep them out of logs (HTTP errors quote the URL too). */
const withoutQueries = (text: string) => text.replaceAll(/\?[^\s)"']*/g, "");

const blocked = (message: string) => new SourceBlocked({ source: NAME, message });

const notFound = (message: string) => new ApkNotFound({ source: NAME, message });

/** `context` names the file when a version has several, as in `version code 93554240: `. */
const fromWeb = (error: WebError, context = "") =>
  error.status === 404
    ? notFound(`${context}${withoutQueries(error.url)}: not found`)
    : blocked(context + withoutQueries(`${error.url}: ${error.message}`));

/**
 * Version code endings and the architecture they stand for, as Google numbers YouTube Music: 9.30.53
 * is 93053240 with arm64-v8a libraries, 9.35.54 is 93554230 with armeabi-v7a libraries.
 */
const VERSION_CODE_ABIS: ReadonlyArray<readonly [string, string]> = [
  ["240", "arm64-v8a"],
  ["230", "armeabi-v7a"],
];

/** The architecture a version code suggests, if it ends like one in `VERSION_CODE_ABIS`. */
export const versionCodeAbi = (versionCode: string): string | undefined =>
  VERSION_CODE_ABIS.find(([ending]) => versionCode.endsWith(ending))?.[1];

/** 0 when the version code suggests `arch`, 1 when it suggests nothing, 2 for another architecture. */
const hintRank = (file: ApkPureFile, arch: string): number => {
  const hint = versionCodeAbi(file.versionCode);

  if (hint === undefined) return 1;

  return hint === arch ? 0 : 2;
};

/**
 * Plain APK entries in the order to try them: the ones whose version code suggests `arch` first,
 * other architectures last. Only an order: the libraries in the downloaded file decide.
 */
export const plainApksFor = (
  files: ReadonlyArray<ApkPureFile>,
  arch: string,
): ReadonlyArray<ApkPureFile> =>
  files
    .filter((file) => file.type === "APK")
    .toSorted((a, b) => hintRank(a, arch) - hintRank(b, arch));

/**
 * APKPure, through the version list its own app uses. Only plain APKs are taken (XAPK bundles are a
 * different format from APKMirror's). A version can have one per architecture, so each is tried in
 * turn and one whose native libraries leave out the wanted architecture is skipped. The caller still
 * checks the signing certificate, as for every source.
 */
export const apkPureSource = (web: WebClient, fs: FileSystem.FileSystem): ApkSource => {
  const readBytes = (path: string) =>
    fs.readFile(path).pipe(Effect.mapError((error) => blocked(`${path}: ${error.message}`)));

  /** Download one entry and keep it only when its libraries cover the wanted architecture. */
  const fetchFile = Effect.fn("apkpure.fetchFile")(function* (
    apk: ApkPureFile,
    request: ApkRequest,
    destination: string,
  ) {
    const downloaded = yield* web
      .download(apk.url, destination)
      .pipe(Effect.mapError((error) => fromWeb(error, `version code ${apk.versionCode}: `)));

    if (!looksLikeZip(downloaded.head)) {
      return yield* blocked(`version code ${apk.versionCode}: the download was not an APK archive`);
    }

    const bytes = yield* readBytes(destination);

    const abis = yield* Effect.try({
      try: () => nativeAbis(bytes),
      catch: (cause) =>
        blocked(`version code ${apk.versionCode}: not a readable APK: ${String(cause)}`),
    });

    if (abis.length > 0 && !abis.includes(request.arch)) {
      return yield* notFound(
        `the ${request.version} APK (version code ${apk.versionCode}) has ${abis.join(", ")} libraries, not ${request.arch}`,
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

  const fetch = Effect.fn("apkpure.fetch")(function* (request: ApkRequest) {
    const listPath = `${request.destination}.apkpure-versions.pb`;

    yield* web
      .download(`${VERSIONS_URL}${encodeURIComponent(request.packageName)}`, listPath, API_HEADERS)
      .pipe(Effect.mapError(fromWeb));

    const files = parseVersionList(yield* readBytes(listPath)).filter(
      (file) => file.packageName === request.packageName,
    );

    if (files.length === 0) return yield* blocked("the version list came back empty");

    const matches = files.filter((file) => file.version === request.version);

    if (matches.length === 0) return yield* notFound(`${request.version} not in the version list`);

    const apks = plainApksFor(matches, request.arch);

    if (apks.length === 0) {
      const types = [...new Set(matches.map((file) => file.type))].join(", ");

      return yield* notFound(`${request.version} is offered only as ${types}, not as a plain APK`);
    }

    const destination = `${request.destination}.apk`;
    const failures: Array<SourceBlocked | ApkNotFound> = [];

    for (const apk of apks) {
      const result = yield* Effect.result(fetchFile(apk, request, destination));

      if (Result.isSuccess(result)) return result.success;

      failures.push(result.failure);
    }

    const message = failures.map((failure) => failure.message).join("; ");

    // Blocked when some file could not be checked at all; not found when every file was the wrong build.
    if (failures.some((failure) => Predicate.isTagged(failure, "SourceBlocked"))) {
      return yield* blocked(message);
    }

    return yield* notFound(message);
  });

  return { name: NAME, fetch };
};
