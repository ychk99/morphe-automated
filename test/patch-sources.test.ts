import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { SourceConfig } from "../src/config/schema.ts";
import type { Release } from "../src/domain/github.ts";
import type { PackageInfo } from "../src/domain/patches.ts";
import { candidateVersions, chooseAppVersion, outOfReach } from "../src/plan/target.ts";
import { GitHub } from "../src/services/GitHub.ts";
import { packageTargets, resolveBundle } from "../src/services/patch-sources.ts";

const HOUR = 3_600_000;

const now = Date.parse("2026-10-05T04:17:00Z");

const release = (
  tag: string,
  publishedAt: string,
  digest: string | null = `sha256:${"ab".repeat(32)}`,
): Release => ({
  id: 1,
  tag_name: tag,
  name: tag,
  draft: false,
  prerelease: false,
  published_at: publishedAt,
  html_url: "",
  body: null,
  assets: [
    {
      id: 1,
      name: `patches-${tag.slice(1)}.mpp`,
      size: 1,
      digest,
      browser_download_url: `https://example.test/${tag}.mpp`,
    },
  ],
});

const fakeGitHub = (
  releases: ReadonlyArray<Release>,
  files: Record<string, string>,
  changes: Record<string, ReadonlyArray<string>> = {},
) =>
  Layer.succeed(
    GitHub,
    GitHub.of({
      releases: () => Effect.succeed(releases),
      releaseByTag: () => Effect.die("unused"),
      rawFile: (repo, ref, path) => {
        const body = files[`${repo}@${ref}:${path}`];

        return body === undefined
          ? Effect.die(new Error(`unexpected fetch ${repo}@${ref}:${path}`))
          : Effect.succeed(body);
      },
      fileChanges: (repo, path, since) => {
        const commits = changes[`${repo}:${path} since ${new Date(since).toISOString()}`];

        return commits === undefined
          ? Effect.die(new Error(`unexpected history of ${repo}:${path}`))
          : Effect.succeed(commits);
      },
      assetJson: () => Effect.die("unused"),
    }),
  );

const source = (overrides: Partial<SourceConfig> = {}): SourceConfig => ({
  repo: "o/r",
  cooldown_hours: 6,
  versions: "patches-list",
  ...overrides,
});

describe("resolveBundle", () => {
  it.effect("applies the cooldown and reports the digest and successor", () =>
    Effect.gen(function* () {
      const releases = [
        release("v3.51.0", "2026-10-05T02:00:00Z"),
        release("v3.50.0", "2026-10-04T05:24:00Z"),
        release("v3.49.0", "2026-10-03T05:19:00Z"),
      ];

      const bundle = yield* resolveBundle("x", source(), now).pipe(
        Effect.provide(fakeGitHub(releases, {})),
      );

      assert.strictEqual(bundle.tag, "v3.50.0");
      assert.strictEqual(bundle.sha256, "ab".repeat(32));
      assert.strictEqual(bundle.successorTag, "v3.51.0");
      assert.strictEqual(bundle.publishedAt, Date.parse("2026-10-04T05:24:00Z"));
    }),
  );

  it.effect("refuses an asset GitHub has no digest for", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        resolveBundle("x", source(), now).pipe(
          Effect.provide(fakeGitHub([release("v1.0.0", "2026-09-01T00:00:00Z", null)], {})),
        ),
      );

      assert.strictEqual(error._tag, "GitHubError");
    }),
  );

  it.effect("fails when nothing is old enough", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        resolveBundle("x", source({ cooldown_hours: 24 * HOUR }), now).pipe(
          Effect.provide(fakeGitHub([release("v1.0.0", "2026-10-05T03:00:00Z")], {})),
        ),
      );

      assert.strictEqual(error._tag, "NoEligibleRelease");
    }),
  );
});

describe("packageTargets", () => {
  const bundle = {
    source: "morphe",
    repo: "o/r",
    tag: "v1.45.0",
    assetName: "patches-1.45.0.mpp",
    assetUrl: "",
    sha256: "",
    signatureUrl: undefined,
    successorTag: undefined,
    publishedAt: 0,
  };

  it.effect("reads versions and signatures from patches-list.json at the tag", () =>
    Effect.gen(function* () {
      const list = JSON.stringify({
        version: "1.45.0",
        patches: [
          {
            name: "p",
            compatiblePackages: [
              {
                packageName: "com.example",
                apkFileType: "APK_REQUIRED",
                signatures: ["AA"],
                targets: [
                  { version: "2.0.0", isExperimental: true },
                  { version: "1.5.0", isExperimental: false },
                ],
              },
            ],
          },
        ],
      });

      const info = yield* packageTargets(bundle, source(), "com.example").pipe(
        Effect.provide(fakeGitHub([], { "o/r@v1.45.0:patches-list.json": list })),
      );

      assert.deepStrictEqual(info?.signatures, ["aa"]);

      const chosen = yield* chooseAppVersion(info, "com.example", {
        pin: undefined,
        allowExperimental: false,
      });

      assert.strictEqual(chosen, "1.5.0");

      const experimental = yield* chooseAppVersion(info, "com.example", {
        pin: undefined,
        allowExperimental: true,
      });

      assert.strictEqual(experimental, "2.0.0");
    }),
  );

  it.effect("ignores targets that carry no version", () =>
    Effect.gen(function* () {
      const list = JSON.stringify({
        version: "1.45.0",
        patches: [
          {
            name: "p",
            compatiblePackages: [
              {
                packageName: "com.example",
                targets: [
                  { version: null, isExperimental: false },
                  { version: "1.0.0", isExperimental: false },
                ],
              },
            ],
          },
        ],
      });

      const info = yield* packageTargets(bundle, source(), "com.example").pipe(
        Effect.provide(fakeGitHub([], { "o/r@v1.45.0:patches-list.json": list })),
      );

      assert.deepStrictEqual(info?.versions, [{ version: "1.0.0", experimental: false }]);
    }),
  );

  it.effect("reads the generated shape (compatibility details, versions record)", () =>
    Effect.gen(function* () {
      const list = JSON.stringify({
        version: "0.67.1",
        appNames: { "com.zhiliaoapp.musically": "TikTok" },
        patches: [
          {
            name: "Downloads",
            compatiblePackages: { "com.zhiliaoapp.musically": ["47.1.3", "47.1.4"] },
            compatibility: [
              {
                name: "TikTok",
                packageName: "com.zhiliaoapp.musically",
                signatures: ["9041803E91BCB814B4B4399FB5C85A91640B755E5E8BA76813814BF4CF2AB5BA"],
                targets: [
                  { version: "47.1.3", experimental: false },
                  { version: "47.1.4", experimental: true },
                ],
              },
            ],
          },
          // A patch the generated list records only as a version, with no compatibility details.
          { name: "Settings", compatiblePackages: { "com.zhiliaoapp.musically": ["47.1.2"] } },
        ],
      });

      const info = yield* packageTargets(
        { ...bundle, tag: "v0.67.1" },
        source(),
        "com.zhiliaoapp.musically",
      ).pipe(Effect.provide(fakeGitHub([], { "o/r@v0.67.1:patches-list.json": list })));

      assert.strictEqual(info?.apkFileType, null);
      assert.deepStrictEqual(info?.signatures, [
        "9041803e91bcb814b4b4399fb5c85a91640b755e5e8ba76813814bf4cf2ab5ba",
      ]);
      assert.deepStrictEqual(info?.versions, [
        { version: "47.1.3", experimental: false },
        { version: "47.1.4", experimental: true },
        { version: "47.1.2", experimental: false },
      ]);

      const chosen = yield* chooseAppVersion(info, "com.zhiliaoapp.musically", {
        pin: undefined,
        allowExperimental: false,
      });

      assert.strictEqual(chosen, "47.1.3");
    }),
  );

  describe("when the tag still holds the list of the release before", () => {
    const listFor = (version: string, target: string) =>
      JSON.stringify({
        version,
        patches: [
          {
            name: "p",
            compatiblePackages: [{ packageName: "com.example", targets: [{ version: target }] }],
          },
        ],
      });

    const lagging = {
      ...bundle,
      tag: "v2.8.0",
      publishedAt: Date.parse("2026-12-25T12:28:12Z"),
    };

    const history = "o/r:patches-list.json since 2026-12-25T12:28:12.000Z";

    it.effect("reads the list committed right after the release", () =>
      Effect.gen(function* () {
        const info = yield* packageTargets(lagging, source(), "com.example").pipe(
          Effect.provide(
            fakeGitHub(
              [],
              {
                "o/r@v2.8.0:patches-list.json": listFor("2.8.0-dev.7", "1.0.0"),
                "o/r@c1:patches-list.json": listFor("2.8.0", "2.0.0"),
              },
              // A newer release is out but still in its cooldown: its list is not the one to use.
              { [history]: ["c1", "c2"] },
            ),
          ),
        );

        assert.deepStrictEqual(info?.versions, [{ version: "2.0.0", experimental: false }]);
      }),
    );

    it.effect("skips later lists that are for another release", () =>
      Effect.gen(function* () {
        const info = yield* packageTargets(lagging, source(), "com.example").pipe(
          Effect.provide(
            fakeGitHub(
              [],
              {
                "o/r@v2.8.0:patches-list.json": listFor("2.8.0-dev.7", "1.0.0"),
                "o/r@c1:patches-list.json": listFor("2.8.1-dev.1", "3.0.0"),
                "o/r@c2:patches-list.json": listFor("2.8.0", "2.0.0"),
              },
              { [history]: ["c1", "c2"] },
            ),
          ),
        );

        assert.deepStrictEqual(info?.versions, [{ version: "2.0.0", experimental: false }]);
      }),
    );

    it.effect("fails when no later list is for the release", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          packageTargets(lagging, source(), "com.example").pipe(
            Effect.provide(
              fakeGitHub(
                [],
                {
                  "o/r@v2.8.0:patches-list.json": listFor("2.8.0-dev.7", "1.0.0"),
                  "o/r@c1:patches-list.json": listFor("2.9.0", "3.0.0"),
                },
                { [history]: ["c1"] },
              ),
            ),
          ),
        );

        assert.strictEqual(error._tag, "GitHubError");
        assert.include(error.message, "2.8.0-dev.7");
      }),
    );
  });

  it.effect("reads the lagging patches-bundle.json from the successor's tag", () =>
    Effect.gen(function* () {
      const info = yield* packageTargets(
        { ...bundle, tag: "v3.50.0", successorTag: "v3.51.0" },
        source({ versions: "bundle" }),
        "com.twitter.android",
      ).pipe(
        Effect.provide(
          fakeGitHub([], {
            "o/r@v3.51.0:patches-bundle.json": JSON.stringify({
              version: "v3.50.0",
              app_version: "12.29.1-prod.01",
            }),
          }),
        ),
      );

      assert.deepStrictEqual(info?.versions, [{ version: "12.29.1-prod.01", experimental: false }]);
    }),
  );

  it.effect("rejects a bundle file that describes a different release", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        packageTargets(
          { ...bundle, tag: "v3.49.0" },
          source({ versions: "bundle" }),
          "com.twitter.android",
        ).pipe(
          Effect.provide(
            fakeGitHub([], {
              "o/r@main:patches-bundle.json": JSON.stringify({
                version: "v3.51.0",
                app_version: "1",
              }),
            }),
          ),
        ),
      );

      assert.strictEqual(error._tag, "GitHubError");
    }),
  );
});

describe("chooseAppVersion", () => {
  it.effect("a pin always wins", () =>
    Effect.gen(function* () {
      const chosen = yield* chooseAppVersion(undefined, "com.example", {
        pin: "9.9.9",
        allowExperimental: false,
      });

      assert.strictEqual(chosen, "9.9.9");
    }),
  );

  it.effect("fails when the package is not patched", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        chooseAppVersion(undefined, "com.example", { pin: undefined, allowExperimental: false }),
      );

      assert.strictEqual(error._tag, "NoCompatibleVersion");
    }),
  );
});

describe("candidateVersions", () => {
  const info: PackageInfo = {
    packageName: "com.example",
    apkFileType: "APK_REQUIRED",
    signatures: [],
    versions: [
      { version: "9.30.53", experimental: false },
      { version: "9.47.52", experimental: true },
      { version: "9.35.54", experimental: false },
      { version: "9.15.51", experimental: false },
    ],
  };

  const stable = { pin: undefined, allowExperimental: false };

  it("lists the supported versions newest first, experimental ones only when allowed", () => {
    assert.deepStrictEqual(candidateVersions(info, stable, undefined), [
      "9.35.54",
      "9.30.53",
      "9.15.51",
    ]);

    assert.deepStrictEqual(
      candidateVersions(info, { ...stable, allowExperimental: true }, undefined),
      ["9.47.52", "9.35.54", "9.30.53", "9.15.51"],
    );
  });

  it("goes down to the published version but never below it", () => {
    assert.deepStrictEqual(candidateVersions(info, stable, "9.30.53"), ["9.35.54", "9.30.53"]);
    assert.deepStrictEqual(candidateVersions(info, stable, "9.31.0"), ["9.35.54"]);
    assert.deepStrictEqual(candidateVersions(info, stable, "9.36.0"), []);
  });

  it("a pin wins, even below the published version", () => {
    assert.deepStrictEqual(candidateVersions(info, { ...stable, pin: "9.15.51" }, "9.30.53"), [
      "9.15.51",
    ]);
  });
});

describe("outOfReach", () => {
  const release = { source: "morphe", tag: "v2.5.0", publishedAt: now - 50 * HOUR };

  it("fails a build 48 hours after the patch release", () => {
    assert.strictEqual(
      outOfReach("21.35.448", release, now),
      "21.35.448, the newest version morphe v2.5.0 supports, is still not downloadable 50 hours after that release",
    );

    assert.isDefined(outOfReach("21.35.448", { ...release, publishedAt: now - 48 * HOUR }, now));
  });

  it("lets it pass with a warning during the first 48 hours", () => {
    assert.isUndefined(
      outOfReach("21.35.448", { ...release, publishedAt: now - 47.9 * HOUR }, now),
    );
  });

  it("lets it pass when the release has no publication time", () => {
    assert.isUndefined(outOfReach("21.35.448", { ...release, publishedAt: Number.NaN }, now));
  });
});
