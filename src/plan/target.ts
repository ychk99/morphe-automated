import { Effect } from "effect";
import { NoCompatibleVersion } from "../domain/errors.ts";
import type { PackageInfo } from "../domain/patches.ts";
import { compareVersions, newest } from "../domain/version.ts";

export interface TargetOptions {
  readonly pin: string | undefined;
  readonly allowExperimental: boolean;
}

/** The app version to patch: the pin, else the newest version the patches support. */
export const chooseAppVersion = (
  info: PackageInfo | undefined,
  packageName: string,
  options: TargetOptions,
) => {
  if (options.pin !== undefined) return Effect.succeed(options.pin);

  if (info === undefined) {
    return Effect.fail(
      new NoCompatibleVersion({
        packageName,
        message: "the patch bundle does not patch this package",
      }),
    );
  }

  const candidates = info.versions.filter((v) => options.allowExperimental || !v.experimental);
  const best = newest(candidates, (v) => v.version);

  if (best === undefined) {
    return Effect.fail(
      new NoCompatibleVersion({
        packageName,
        message: `no ${options.allowExperimental ? "" : "non-experimental "}version is listed; set allow_experimental or pin "version"`,
      }),
    );
  }

  return Effect.succeed(best.version);
};

/**
 * The versions a build may use, in the order to try them when a version cannot be downloaded: the
 * pin alone, else every supported version from the newest down to `floor`, the version of the app's
 * newest release, so an installed app is never downgraded. Empty when every supported version is
 * older than `floor`.
 */
export const candidateVersions = (
  info: PackageInfo | undefined,
  options: TargetOptions,
  floor: string | undefined,
): ReadonlyArray<string> => {
  if (options.pin !== undefined) return [options.pin];

  return (info?.versions ?? [])
    .flatMap((v) =>
      (options.allowExperimental || !v.experimental) &&
      (floor === undefined || compareVersions(v.version, floor) >= 0)
        ? [v.version]
        : [],
    )
    .toSorted((a, b) => compareVersions(b, a));
};

/** How long the newest supported version may be out of reach before a build fails: two daily runs. */
export const OUT_OF_REACH_HOURS = 48;

/** The patch release whose list of supported versions the build follows. */
export interface SupportingRelease {
  readonly source: string;
  readonly tag: string;
  /** Milliseconds since the epoch. */
  readonly publishedAt: number;
}

/**
 * Why a build fails when no source could supply `newest`, the newest supported version, even if it
 * kept or published an older one: `release`, the patch release the build follows, came out more
 * than OUT_OF_REACH_HOURS before `now`. Undefined during those first hours, while a source may
 * still get it.
 */
export const outOfReach = (
  newest: string,
  release: SupportingRelease,
  now: number,
): string | undefined => {
  const hours = Math.floor((now - release.publishedAt) / 3_600_000);

  return hours >= OUT_OF_REACH_HOURS
    ? `${newest}, the newest version ${release.source} ${release.tag} supports, is still not downloadable ${hours} hours after that release`
    : undefined;
};
