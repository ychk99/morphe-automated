import { inflateRawSync } from "node:zlib";
import { VerificationError } from "../domain/errors.ts";

const fail = (message: string) => new VerificationError({ kind: "signature", message });

const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);

const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

interface Zip {
  readonly entryCount: number;
  readonly centralDirectoryOffset: number;
  readonly centralDirectorySize: number;
}

const readEndOfCentralDirectory = (view: DataView): Zip => {
  const earliest = Math.max(0, view.byteLength - 22 - 0xffff);

  for (let offset = view.byteLength - 22; offset >= earliest; offset--) {
    if (u32(view, offset) === 0x06054b50) {
      return {
        entryCount: u16(view, offset + 10),
        centralDirectorySize: u32(view, offset + 12),
        centralDirectoryOffset: u32(view, offset + 16),
      };
    }
  }

  throw fail("not a ZIP archive (no end of central directory)");
};

/** ABIs an APK carries native libraries for (`lib/<abi>/...`); empty for an APK without any. */
export const nativeAbis = (apk: Uint8Array): ReadonlyArray<string> => {
  const view = viewOf(apk);
  const zip = readEndOfCentralDirectory(view);
  const decoder = new TextDecoder();
  const abis = new Set<string>();

  let cursor = zip.centralDirectoryOffset;
  const end = zip.centralDirectoryOffset + zip.centralDirectorySize;

  while (cursor + 46 <= end && u32(view, cursor) === 0x02014b50) {
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const name = decoder.decode(apk.subarray(cursor + 46, cursor + 46 + nameLength));
    const abi = /^lib\/([^/]+)\//.exec(name)?.[1];

    if (abi !== undefined) abis.add(abi);

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return [...abis];
};

/** The uncompressed contents of the entry called `name`, such as `AndroidManifest.xml`; undefined when there is none. */
export const zipEntry = (archive: Uint8Array, name: string): Uint8Array | undefined => {
  const view = viewOf(archive);
  const zip = readEndOfCentralDirectory(view);
  const decoder = new TextDecoder();

  let cursor = zip.centralDirectoryOffset;
  const end = zip.centralDirectoryOffset + zip.centralDirectorySize;

  while (cursor + 46 <= end && u32(view, cursor) === 0x02014b50) {
    const nameLength = u16(view, cursor + 28);
    const entryName = decoder.decode(archive.subarray(cursor + 46, cursor + 46 + nameLength));

    if (entryName === name) {
      const method = u16(view, cursor + 10);
      const localOffset = u32(view, cursor + 42);

      if (u32(view, localOffset) !== 0x04034b50) {
        throw fail(`${JSON.stringify(name)} has no local header`);
      }

      const dataStart =
        localOffset + 30 + u16(view, localOffset + 26) + u16(view, localOffset + 28);

      const data = archive.subarray(dataStart, dataStart + u32(view, cursor + 20));

      if (method === 0) return data;

      if (method === 8) return new Uint8Array(inflateRawSync(data));

      throw fail(`${JSON.stringify(name)} uses unsupported ZIP method ${method}`);
    }

    cursor += 46 + nameLength + u16(view, cursor + 30) + u16(view, cursor + 32);
  }

  return undefined;
};

export interface BundleApk {
  /** Its name inside the bundle: `base.apk`, `split_config.arm64_v8a.apk`, `config.fr.apk`... */
  readonly name: string;
  readonly data: Uint8Array;
}

/**
 * Every APK inside an APKM/XAPK/APKS bundle (the base and each split), uncompressed. A bundle that
 * names an entry twice, whose local and central names differ, or whose directory holds fewer entries
 * than its end record states is refused, so that the APKs checked are the ones a merge reads.
 */
export const bundleApks = (bundle: Uint8Array): ReadonlyArray<BundleApk> => {
  const view = viewOf(bundle);
  const zip = readEndOfCentralDirectory(view);
  const decoder = new TextDecoder();
  const names = new Set<string>();
  const apks: BundleApk[] = [];

  let cursor = zip.centralDirectoryOffset;
  const end = zip.centralDirectoryOffset + zip.centralDirectorySize;

  while (cursor + 46 <= end && u32(view, cursor) === 0x02014b50) {
    const method = u16(view, cursor + 10);
    const compressedSize = u32(view, cursor + 20);
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const localOffset = u32(view, cursor + 42);
    const name = decoder.decode(bundle.subarray(cursor + 46, cursor + 46 + nameLength));
    const key = name.toLowerCase();

    if (names.has(key)) throw fail(`bundle holds ${JSON.stringify(name)} twice`);

    names.add(key);

    if (key.endsWith(".apk")) {
      const localNameLength = u16(view, localOffset + 26);

      const localName = decoder.decode(
        bundle.subarray(localOffset + 30, localOffset + 30 + localNameLength),
      );

      if (u32(view, localOffset) !== 0x04034b50 || localName !== name) {
        throw fail(`bundle entry ${JSON.stringify(name)} does not match its local header`);
      }

      const dataStart = localOffset + 30 + localNameLength + u16(view, localOffset + 28);
      const data = bundle.subarray(dataStart, dataStart + compressedSize);

      if (method !== 0 && method !== 8) {
        throw fail(`${JSON.stringify(name)} uses unsupported ZIP method ${method}`);
      }

      apks.push({ name, data: method === 0 ? data : new Uint8Array(inflateRawSync(data)) });
    }

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  if (names.size !== zip.entryCount) throw fail("bundle directory is incomplete");

  if (apks.length === 0) throw fail("bundle holds no APK");

  return apks;
};
