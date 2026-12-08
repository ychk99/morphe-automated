import { Effect, FileSystem, Path } from "effect";
import { APKMIRROR_WEB_OPTIONS, apkMirrorSource } from "../apk/apkmirror.ts";
import { apkPureSource } from "../apk/apkpure.ts";
import { archiveSource } from "../apk/archive.ts";
import { githubSource } from "../apk/github.ts";
import { fetchNewestApk } from "../apk/source.ts";
import { uptodownSource } from "../apk/uptodown.ts";
import { verifyStockApk } from "../apk/verify.ts";
import type { LoadedConfig } from "../config/load.ts";
import { ApkNotFound, PatchError, VerificationError } from "../domain/errors.ts";
import type { BuildManifest, FingerprintInputs } from "../domain/manifest.ts";
import { runPatch } from "../patch/morphe.ts";
import { fingerprint } from "../plan/fingerprint.ts";
import { publishRelease } from "../release/publish.ts";
import { apkAssetName } from "../release/naming.ts";
import { fetchVerified } from "../services/artifacts.ts";
import { CurlWeb } from "../services/Curl.ts";
import { GitHub } from "../services/GitHub.ts";
import { gpgVerify } from "../services/gpg.ts";
import { Web, withHeaders } from "../services/Web.ts";
import { sha256Hex } from "../util/hash.ts";
import { withSigningKey } from "../signing/keystore.ts";
import type { AppPlan } from "./plan.ts";

export interface BuildOptions {
  readonly config: LoadedConfig;
  /** Directory holding `sources.toml`; `gpg_public_key` paths are relative to it. */
  readonly configRoot: string;
  /** Scratch space; everything below is safe to delete. */
  readonly workRoot: string;
  /** Create the GitHub release. Without it the patched APK is only left in the work directory. */
  readonly publish: boolean;
  readonly repo: string | undefined;
}

/** What a build ended with. */
export interface BuildResult {
  /** The patched APK; undefined when there was nothing new to build. */
  readonly output: string | undefined;
  /** The app version built, or the published one kept. */
  readonly appVersion: string;
  /** Newer supported versions no source could supply, one message each, newest first. */
  readonly unavailable: ReadonlyArray<string>;
}

const BROWSER_UA = APKMIRROR_WEB_OPTIONS.headers["user-agent"];

/**
 * Download every input, patch, sign, and (optionally) publish. The stock APK is the newest of the
 * plan's candidate versions a source can supply; the build is named after that version. Returns
 * without building when the search reaches the version already published with the same inputs, or
 * when no candidate can be downloaded but a published build can be kept.
 */
export const buildApp = Effect.fn("buildApp")(function* (plan: AppPlan, options: BuildOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { app } = plan;
  const directory = path.join(options.workRoot, app.slug);
  yield* fs.makeDirectory(directory, { recursive: true });

  const github = yield* GitHub;
  const web = yield* Web;
  // APKMirror refuses Bun's TLS fingerprint on download pages but accepts curl.
  const mirror = yield* CurlWeb;
  const uptodown = withHeaders(web, { "user-agent": BROWSER_UA });
  const inputsFor = (appVersion: string): FingerprintInputs => ({ ...plan.inputs, appVersion });

  // APKPure and the Internet Archive mirror before APKMirror: since December 2026 APKMirror's
  // download links answer GitHub's runners with 403, even through trawl; both others answer there.
  const search = yield* fetchNewestApk(
    [
      githubSource(github, web),
      apkPureSource(web, fs),
      archiveSource(web, fs, plan.expectedSignatures),
      apkMirrorSource(mirror),
      uptodownSource(uptodown),
    ],
    {
      packageName: app.config.package,
      arch: app.config.arch,
      apkFileType: plan.apkFileType,
      download: app.config.download,
      destination: path.join(directory, "stock"),
    },
    plan.candidates,
    // Publishing skips the build the newest release already holds, so the search can stop there.
    (version) =>
      options.publish &&
      plan.previous !== undefined &&
      fingerprint(plan.previous) === fingerprint(inputsFor(version)),
  );

  if (search.found === undefined) {
    // A pinned version or a first build has no published build to fall back on: an error, as before.
    const kept =
      search.stoppedAt ??
      (app.config.version === undefined ? plan.previous?.appVersion : undefined);

    if (kept === undefined) {
      return yield* new ApkNotFound({ source: "all", message: search.unavailable.join("; ") });
    }

    return {
      output: undefined,
      appVersion: kept,
      unavailable: search.unavailable,
    } satisfies BuildResult;
  }

  const { version, file: stock } = search.found;
  const inputs = inputsFor(version);

  yield* Effect.logInfo(
    `[${app.slug}] got ${version} as ${stock.kind} from ${stock.source} (${stock.size} bytes)`,
  );

  const verification = yield* verifyStockApk(stock, plan.expectedSignatures);

  if (verification.verified) {
    yield* Effect.logInfo(`[${app.slug}] stock APK signed by ${verification.certSha256}: verified`);
  } else {
    yield* Effect.logWarning(
      `[${app.slug}] stock APK signed by ${verification.certSha256}, but no known fingerprint to compare it with. Add it to expected_signatures to enforce it.`,
    );
  }

  yield* fs.makeDirectory(path.join(options.workRoot, "cli"), { recursive: true });
  yield* Effect.logInfo(`[${app.slug}] downloading Morphe CLI ${plan.cli.version}`);
  const cliJar = path.join(options.workRoot, "cli", plan.cli.assetName);
  yield* fetchVerified(plan.cli.assetUrl, cliJar, plan.cli.sha256);

  const bundles: string[] = [];

  for (const bundle of plan.bundles) {
    yield* Effect.logInfo(`[${app.slug}] downloading ${bundle.source} ${bundle.tag}`);
    const file = path.join(directory, `${bundle.source}-${bundle.assetName}`);
    yield* fetchVerified(bundle.assetUrl, file, bundle.sha256);

    const key = options.config.sources[bundle.source]?.gpg_public_key;

    if (key !== undefined) {
      if (bundle.signatureUrl === undefined) {
        return yield* new VerificationError({
          kind: "signature",
          message: `${bundle.source} ${bundle.tag} has no .asc signature but a gpg_public_key is configured`,
        });
      }

      const signature = `${file}.asc`;
      yield* web.download(bundle.signatureUrl, signature);
      yield* gpgVerify(file, signature, path.join(options.configRoot, key));
      yield* Effect.logInfo(`[${app.slug}] ${bundle.source} signature verified`);
    }

    bundles.push(file);
  }

  const output = path.join(directory, "patched.apk");
  yield* withSigningKey(options.config.certSha256, (key) =>
    runPatch({
      cliJar,
      bundles,
      input: stock.path,
      output,
      scratch: path.join(directory, "scratch"),
      arch: app.config.arch,
      patches: app.config.patches,
      key,
    }),
  );

  const bytes = yield* fs
    .readFile(output)
    .pipe(Effect.mapError((error) => new PatchError({ message: error.message })));

  yield* Effect.logInfo(`[${app.slug}] built ${output} (${bytes.byteLength} bytes)`);

  if (options.publish) {
    if (options.repo === undefined) {
      return yield* new PatchError({ message: "cannot publish: GITHUB_REPOSITORY is not set" });
    }

    const manifest: BuildManifest = {
      schema: 1,
      fingerprint: fingerprint(inputs),
      inputs,
      builtAt: new Date().toISOString(),
      apk: {
        name: apkAssetName(app.slug, app.config.arch),
        sha256: sha256Hex(bytes),
        size: bytes.byteLength,
      },
    };

    yield* publishRelease({
      repo: options.repo,
      identity: {
        slug: app.slug,
        name: app.config.name,
        inputs,
        fingerprint: manifest.fingerprint,
      },
      apkPath: output,
      manifest,
      bundles: plan.bundles.map(({ source, repo, tag }) => ({ source, repo, tag })),
      cliVersion: plan.cli.version,
      workDirectory: directory,
    });
  }

  return { output, appVersion: version, unavailable: search.unavailable } satisfies BuildResult;
});
