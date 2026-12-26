import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Match } from "effect";
import { parseApp } from "../src/config/load.ts";
import type { LoadedConfig } from "../src/config/load.ts";
import type { Release } from "../src/domain/github.ts";
import type { BuildManifest } from "../src/domain/manifest.ts";
import { MANIFEST_ASSET } from "../src/release/naming.ts";
import { GitHub } from "../src/services/GitHub.ts";
import { planApp } from "../src/pipeline/plan.ts";

const NOW = Date.parse("2026-10-05T04:17:00Z");

const digest = (hex: string) => `sha256:${hex.repeat(32)}`;

const release = (tag: string, publishedAt: string, assetName: string, hex: string): Release => ({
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
      name: assetName,
      size: 1,
      digest: digest(hex),
      browser_download_url: `https://dl/${tag}/${assetName}`,
    },
  ],
});

const listWith = (targets: ReadonlyArray<{ version: string; isExperimental: boolean }>) =>
  JSON.stringify({
    version: "1.45.0",
    patches: [
      {
        name: "p",
        compatiblePackages: [
          {
            packageName: "com.google.android.youtube",
            apkFileType: "APK_REQUIRED",
            signatures: ["AA"],
            targets,
          },
        ],
      },
    ],
  });

const patchesList = listWith([
  { version: "21.38.130", isExperimental: true },
  { version: "21.16.256", isExperimental: false },
]);

const config: LoadedConfig = {
  sources: {
    morphe: { repo: "MorpheApp/morphe-patches", cooldown_hours: 6, versions: "patches-list" },
  },
  certSha256: "cert",
  apps: [],
};

const youtube = parseApp(
  "youtube",
  'name = "YouTube"\npackage = "com.google.android.youtube"\nsources = ["morphe"]\n[download]\n',
);

const world = (previous: BuildManifest | undefined, patchesTag = "v1.45.0", list = patchesList) => {
  const mine = previous
    ? [
        release(
          "youtube-21.16.256-morphe-1.45.0-abc1234",
          "2026-10-03T00:00:00Z",
          MANIFEST_ASSET,
          "00",
        ),
      ]
    : [];

  return Layer.mergeAll(
    Layer.succeed(
      GitHub,
      GitHub.of({
        releases: (repo) =>
          Effect.succeed(
            Match.value(repo).pipe(
              Match.when("MorpheApp/morphe-patches", () => [
                release(
                  patchesTag,
                  "2026-10-02T08:55:00Z",
                  `patches-${patchesTag.slice(1)}.mpp`,
                  "ab",
                ),
              ]),
              Match.when("MorpheApp/morphe-desktop", () => [
                {
                  ...release(
                    "v1.18.1",
                    "2026-10-04T00:00:00Z",
                    "morphe-desktop-1.18.1-all.jar",
                    "cd",
                  ),
                },
              ]),
              Match.orElse(() => mine),
            ),
          ),
        releaseByTag: () => Effect.die("unused"),
        rawFile: () => Effect.succeed(list.replace('"1.45.0"', `"${patchesTag.slice(1)}"`)),
        fileChanges: () => Effect.die("unused"),
        assetJson: () =>
          previous === undefined
            ? Effect.die(new Error("no previous build"))
            : Effect.succeed(previous),
      }),
    ),
  );
};

describe("planApp", () => {
  it.effect("builds when there is no previous release", () =>
    Effect.gen(function* () {
      const app = yield* youtube;

      const plan = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: false,
      }).pipe(Effect.provide(world(undefined)));

      assert.deepStrictEqual(plan.decision, { build: true, reason: "no previous build" });
      assert.strictEqual(plan.inputs.appVersion, "21.16.256");
      assert.strictEqual(plan.inputs.cli, "1.18");
      assert.strictEqual(plan.apkFileType, "APK_REQUIRED");
      assert.deepStrictEqual(plan.expectedSignatures, ["aa"]);
      assert.strictEqual(plan.bundles[0]?.sha256, "ab".repeat(32));
    }),
  );

  it.effect("skips when the previous build used identical inputs", () =>
    Effect.gen(function* () {
      const app = yield* youtube;

      const first = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: false,
      }).pipe(Effect.provide(world(undefined)));

      const manifest: BuildManifest = {
        schema: 1,
        fingerprint: first.fingerprint,
        inputs: first.inputs,
        builtAt: "2026-10-03T00:00:00Z",
        apk: { name: "youtube-arm64-v8a.apk", sha256: "ff", size: 1 },
      };

      const again = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: false,
      }).pipe(Effect.provide(world(manifest)));

      assert.deepStrictEqual(again.decision, { build: false, reason: "up to date" });

      const forced = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: true,
      }).pipe(Effect.provide(world(manifest)));

      assert.strictEqual(forced.decision.build, true);
    }),
  );

  it.effect("rebuilds, and says why, when the patches changed", () =>
    Effect.gen(function* () {
      const app = yield* youtube;

      const first = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: false,
      }).pipe(Effect.provide(world(undefined)));

      const manifest: BuildManifest = {
        schema: 1,
        fingerprint: first.fingerprint,
        inputs: first.inputs,
        builtAt: "2026-10-03T00:00:00Z",
        apk: { name: "youtube-arm64-v8a.apk", sha256: "ff", size: 1 },
      };

      const next = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: false,
      }).pipe(Effect.provide(world(manifest, "v1.46.0")));

      assert.strictEqual(next.decision.build, true);
      assert.strictEqual(next.decision.reason, "patches morphe v1.45.0 -> v1.46.0");
    }),
  );

  it.effect(
    "lists the older supported versions a build may fall back to, down to the published one",
    () =>
      Effect.gen(function* () {
        const app = yield* youtube;

        const first = yield* planApp(app, config, {
          now: NOW,
          repo: "alice/forge",
          force: false,
        }).pipe(Effect.provide(world(undefined)));

        assert.deepStrictEqual(first.candidates, ["21.16.256"]);
        assert.isUndefined(first.previous);

        const manifest: BuildManifest = {
          schema: 1,
          fingerprint: first.fingerprint,
          inputs: first.inputs,
          builtAt: "2026-10-03T00:00:00Z",
          apk: { name: "youtube-arm64-v8a.apk", sha256: "ff", size: 1 },
        };

        const list = listWith([
          { version: "21.38.130", isExperimental: true },
          { version: "21.30.216", isExperimental: false },
          { version: "21.16.256", isExperimental: false },
          { version: "20.26.46", isExperimental: false },
        ]);

        const next = yield* planApp(app, config, {
          now: NOW,
          repo: "alice/forge",
          force: false,
        }).pipe(Effect.provide(world(manifest, "v1.45.0", list)));

        assert.strictEqual(next.inputs.appVersion, "21.30.216");
        assert.deepStrictEqual(next.decision, {
          build: true,
          reason: "app 21.16.256 -> 21.30.216",
        });
        assert.deepStrictEqual(next.candidates, ["21.30.216", "21.16.256"]);
        assert.deepStrictEqual(next.previous, first.inputs);
      }),
  );

  it.effect("plans no build when every supported version is older than the published one", () =>
    Effect.gen(function* () {
      const app = yield* youtube;

      const first = yield* planApp(app, config, {
        now: NOW,
        repo: "alice/forge",
        force: false,
      }).pipe(Effect.provide(world(undefined)));

      const manifest: BuildManifest = {
        schema: 1,
        fingerprint: first.fingerprint,
        inputs: { ...first.inputs, appVersion: "21.20.100" },
        builtAt: "2026-10-03T00:00:00Z",
        apk: { name: "youtube-arm64-v8a.apk", sha256: "ff", size: 1 },
      };

      for (const force of [false, true]) {
        const plan = yield* planApp(app, config, {
          now: NOW,
          repo: "alice/forge",
          force,
        }).pipe(Effect.provide(world(manifest)));

        assert.deepStrictEqual(plan.candidates, []);

        assert.deepStrictEqual(plan.decision, {
          build: false,
          reason: "the newest supported version, 21.16.256, is older than the published 21.20.100",
        });
      }
    }),
  );
});
