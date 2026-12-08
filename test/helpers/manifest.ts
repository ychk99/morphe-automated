import { concat } from "./zip.ts";

const u16 = (n: number) => Uint8Array.of(n & 0xff, (n >> 8) & 0xff);

const u32 = (n: number) =>
  Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);

const NO_INDEX = 0xffffffff;

const STRING = 0x03;

const REFERENCE = 0x01;

const INT_DEC = 0x10;

const encoder = new TextEncoder();

/** A chunk: type, header size, total size, then the rest of the header and the body. */
const chunk = (type: number, header: Uint8Array, body: Uint8Array) =>
  concat(u16(type), u16(8 + header.length), u32(8 + header.length + body.length), header, body);

/** One or two bytes, the high bit set on the first when there are two. */
const utf8Length = (n: number) =>
  n > 0x7f ? Uint8Array.of((n >> 8) | 0x80, n & 0xff) : Uint8Array.of(n);

const utf16 = (text: string) => concat(...Array.from(text, (char) => u16(char.charCodeAt(0))));

const encodeString = (text: string, utf8: boolean) => {
  if (!utf8) return concat(u16(text.length), utf16(text), u16(0));

  const bytes = encoder.encode(text);

  return concat(utf8Length(text.length), utf8Length(bytes.length), bytes, Uint8Array.of(0));
};

const stringPool = (strings: ReadonlyArray<string>, utf8: boolean) => {
  const encoded = strings.map((text) => encodeString(text, utf8));
  const offsets: Uint8Array[] = [];
  let offset = 0;

  for (const bytes of encoded) {
    offsets.push(u32(offset));
    offset += bytes.length;
  }

  const data = concat(...encoded, new Uint8Array((4 - (offset % 4)) % 4));

  const header = concat(
    u32(strings.length),
    u32(0),
    u32(utf8 ? 0x100 : 0),
    u32(28 + strings.length * 4),
    u32(0),
  );

  return chunk(0x0001, header, concat(...offsets, data));
};

const attribute = (namespace: number, name: number, type: number, data: number) =>
  concat(
    u32(namespace),
    u32(name),
    u32(type === STRING ? data : NO_INDEX),
    u16(8),
    Uint8Array.of(0, type),
    u32(data),
  );

export interface ManifestFixture {
  readonly packageName: string;
  readonly versionName: string;
  /** A UTF-8 string pool instead of UTF-16. */
  readonly utf8?: boolean;
  /** `android:versionName="@string/..."` instead of the text. */
  readonly versionNameIsReference?: boolean;
  /** Blank attribute names, as resource shrinkers leave them; the resource map still identifies them. */
  readonly blankNames?: boolean;
  /** The first element's name. */
  readonly element?: string;
}

/** A compiled AndroidManifest.xml as aapt2 writes it, trimmed to the `<manifest>` element. */
export const compiledManifest = (fixture: ManifestFixture): Uint8Array => {
  const blank = fixture.blankNames === true;

  const strings = [
    blank ? "" : "versionCode",
    blank ? "" : "versionName",
    "android",
    "http://schemas.android.com/apk/res/android",
    "package",
    fixture.element ?? "manifest",
    fixture.packageName,
    fixture.versionName,
  ];

  const resourceMap = chunk(0x0180, new Uint8Array(0), concat(u32(0x0101021b), u32(0x0101021c)));
  const namespace = chunk(0x0100, concat(u32(1), u32(NO_INDEX)), concat(u32(2), u32(3)));

  const versionName = fixture.versionNameIsReference
    ? attribute(3, 1, REFERENCE, 0x7f140001)
    : attribute(3, 1, STRING, 7);

  const attributes = [
    attribute(3, 0, INT_DEC, 1561295329),
    versionName,
    attribute(NO_INDEX, 4, STRING, 6),
  ];

  const element = chunk(
    0x0102,
    concat(u32(2), u32(NO_INDEX)),
    concat(
      u32(NO_INDEX),
      u32(5),
      u16(20),
      u16(20),
      u16(attributes.length),
      u16(0),
      u16(0),
      u16(0),
      ...attributes,
    ),
  );

  return chunk(
    0x0003,
    new Uint8Array(0),
    concat(stringPool(strings, fixture.utf8 === true), resourceMap, namespace, element),
  );
};
