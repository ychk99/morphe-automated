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
