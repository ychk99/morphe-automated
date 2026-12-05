import { describe, expect, it } from "vite-plus/test";
import { bundleApks } from "../src/apk/signature.ts";
import { zip } from "./helpers/zip.ts";

const base = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 251);

const split = Uint8Array.of(9, 8, 7);

describe("bundleApks", () => {
  it("returns the base and every split, stored or compressed, and nothing else", () => {
    const bundle = zip([
      { name: "info.json", data: Uint8Array.of(123) },
      { name: "base.apk", data: base },
      { name: "split_config.arm64_v8a.apk", data: split, deflate: true },
    ]);

    expect(bundleApks(bundle)).toEqual([
      { name: "base.apk", data: base },
      { name: "split_config.arm64_v8a.apk", data: split },
    ]);
  });

  it("finds an XAPK base named after the package", () => {
    const bundle = zip([
      { name: "com.example.app.apk", data: base, deflate: true },
      { name: "config.fr.apk", data: split },
    ]);

    expect(bundleApks(bundle).map((apk) => apk.name)).toEqual([
      "com.example.app.apk",
      "config.fr.apk",
    ]);
  });

  it("refuses a bundle without APKs, with an entry twice or with entries missing", () => {
    expect(() => bundleApks(zip([{ name: "manifest.json", data: split }]))).toThrow(/no APK/);

    const twice = zip([
      { name: "base.apk", data: base },
      { name: "BASE.apk", data: split },
    ]);

    expect(() => bundleApks(twice)).toThrow(/twice/);

    const missing = zip([{ name: "base.apk", data: base }]);
    new DataView(missing.buffer).setUint16(missing.length - 22 + 10, 2, true);
    expect(() => bundleApks(missing)).toThrow(/incomplete/);
  });

  it("refuses data that is not a ZIP", () => {
    expect(() => bundleApks(new TextEncoder().encode("<html>blocked</html>"))).toThrow(/not a ZIP/);
  });
});
