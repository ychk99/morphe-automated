import { zipEntry } from "./signature.ts";

/** What an APK's `AndroidManifest.xml` says about the app it holds. */
export interface ManifestInfo {
  readonly packageName: string | undefined;
  /** Undefined when the manifest has none, or names a resource instead of the text itself. */
  readonly versionName: string | undefined;
}

/** Chunk types of Android's binary XML, as in the platform's `ResourceTypes.h`. */
const XML_TYPE = 0x0003;

const STRING_POOL_TYPE = 0x0001;

const RESOURCE_MAP_TYPE = 0x0180;

const START_ELEMENT_TYPE = 0x0102;

/** String pool flag: UTF-8 strings instead of UTF-16. */
const UTF8_POOL = 0x100;

/** Value type of an attribute whose data is a string pool index. */
const STRING_VALUE = 0x03;

const NO_STRING = 0xffffffff;

/** `android:versionName`, which identifies the attribute even when a shrinker blanks its name. */
const VERSION_NAME_ID = 0x0101021c;

const utf8 = new TextDecoder();

const utf16 = new TextDecoder("utf-16le");

/** String `index` of the string pool chunk at `pool`; each string starts with its length. */
const poolString = (xml: Uint8Array, view: DataView, pool: number, index: number) => {
  if (index >= view.getUint32(pool + 8, true)) throw new Error(`no string ${index} in the pool`);

  const offsets = pool + view.getUint16(pool + 2, true);
  let cursor = pool + view.getUint32(pool + 20, true) + view.getUint32(offsets + index * 4, true);

  if ((view.getUint32(pool + 16, true) & UTF8_POOL) !== 0) {
    // The length in UTF-16 units, then in bytes, each in one or two bytes.
    cursor += (view.getUint8(cursor) & 0x80) === 0 ? 1 : 2;
    const first = view.getUint8(cursor);
    const long = (first & 0x80) !== 0;
    const length = long ? ((first & 0x7f) << 8) | view.getUint8(cursor + 1) : first;
    const start = cursor + (long ? 2 : 1);

    return utf8.decode(xml.subarray(start, start + length));
  }

  const first = view.getUint16(cursor, true);
  const long = (first & 0x8000) !== 0;
  const length = long ? (first & 0x7fff) * 0x10000 + view.getUint16(cursor + 2, true) : first;
  const start = cursor + (long ? 4 : 2);

  return utf16.decode(xml.subarray(start, start + length * 2));
};

/**
 * The `package` and `android:versionName` attributes of the `<manifest>` element in a compiled
 * (binary) AndroidManifest.xml. Throws when the bytes are not one.
 */
export const readManifest = (xml: Uint8Array): ManifestInfo => {
  const view = new DataView(xml.buffer, xml.byteOffset, xml.byteLength);

  if (view.getUint16(0, true) !== XML_TYPE) throw new Error("not a compiled XML file");

  let pool: number | undefined;
  let resourceIds: ReadonlyArray<number> = [];
  let cursor = view.getUint16(2, true);

  while (cursor + 8 <= xml.length) {
    const type = view.getUint16(cursor, true);
    const headerSize = view.getUint16(cursor + 2, true);
    const size = view.getUint32(cursor + 4, true);

    if (size < 8 || cursor + size > xml.length) throw new Error("truncated compiled XML");

    if (type === STRING_POOL_TYPE) pool = cursor;

    if (type === RESOURCE_MAP_TYPE) {
      const start = cursor + headerSize;

      resourceIds = Array.from({ length: (size - headerSize) / 4 }, (_, index) =>
        view.getUint32(start + index * 4, true),
      );
    }

    if (type === START_ELEMENT_TYPE) {
      const strings = pool;

      if (strings === undefined) throw new Error("compiled XML without a string pool");

      const text = (index: number) =>
        index === NO_STRING ? undefined : poolString(xml, view, strings, index);

      const element = cursor + headerSize;

      if (text(view.getUint32(element + 4, true)) !== "manifest") {
        throw new Error("the first element is not <manifest>");
      }

      const attributeStart = element + view.getUint16(element + 8, true);
      const attributeSize = view.getUint16(element + 10, true);
      let packageName: string | undefined;
      let versionName: string | undefined;

      for (let index = 0; index < view.getUint16(element + 12, true); index++) {
        const attribute = attributeStart + index * attributeSize;
        const name = view.getUint32(attribute + 4, true);

        // A string value holds its pool index; a reference or a number is not the text itself.
        const value =
          view.getUint8(attribute + 15) === STRING_VALUE
            ? text(view.getUint32(attribute + 16, true))
            : undefined;

        if (text(name) === "package") packageName = value;

        if (resourceIds[name] === VERSION_NAME_ID || text(name) === "versionName") {
          versionName = value;
        }
      }

      return { packageName, versionName };
    }

    cursor += size;
  }

  throw new Error("no <manifest> element");
};

/** The manifest of an APK file's bytes. Throws when it has none or it cannot be read. */
export const apkManifest = (apk: Uint8Array): ManifestInfo => {
  const xml = zipEntry(apk, "AndroidManifest.xml");

  if (xml === undefined) throw new Error("no AndroidManifest.xml");

  return readManifest(xml);
};
