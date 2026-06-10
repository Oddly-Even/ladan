import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";

import { assertZipWithinBounds, ZipBombError } from "@/lib/files/zip-guard";

/**
 * Build a minimal single-entry zip whose central directory DECLARES the given
 * uncompressed size. The guard reads only the directory, so the local entry's
 * actual bytes don't need to match the declaration.
 */
function zipDeclaring(uncompressedSize: number, entryCount = 1): Buffer {
  const name = Buffer.from("word/document.xml");
  const data = deflateRawSync(Buffer.from("<w:document/>"));

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); // local file header signature
  local.writeUInt16LE(8, 8); // method: deflate
  local.writeUInt32LE(data.length, 18); // compressed size
  local.writeUInt32LE(uncompressedSize, 22); // declared uncompressed size
  local.writeUInt16LE(name.length, 26);
  const localBlock = Buffer.concat([local, name, data]);

  const centralEntries: Buffer[] = [];
  for (let i = 0; i < entryCount; i++) {
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory signature
    central.writeUInt16LE(8, 10); // method
    central.writeUInt32LE(data.length, 20); // compressed size
    central.writeUInt32LE(uncompressedSize, 24); // declared uncompressed size
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0, 42); // local header offset
    centralEntries.push(Buffer.concat([central, name]));
  }
  const centralBlock = Buffer.concat(centralEntries);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralBlock.length, 12);
  eocd.writeUInt32LE(localBlock.length, 16); // central directory offset

  return Buffer.concat([localBlock, centralBlock, eocd]);
}

describe("assertZipWithinBounds", () => {
  it("passes a normal small archive", () => {
    expect(() => assertZipWithinBounds(zipDeclaring(10_000))).not.toThrow();
  });

  it("rejects a declared expansion beyond the ratio ceiling", () => {
    // A few hundred packed bytes declaring 10 GB of XML.
    expect(() => assertZipWithinBounds(zipDeclaring(0xf0000000))).toThrow(ZipBombError);
  });

  it("rejects ZIP64 size markers", () => {
    expect(() => assertZipWithinBounds(zipDeclaring(0xffffffff))).toThrow(ZipBombError);
  });

  it("passes non-zip bytes through for the real parser to reject", () => {
    expect(() => assertZipWithinBounds(Buffer.from("not a zip at all"))).not.toThrow();
  });

  it("sums the declared sizes across entries", () => {
    // 200 entries × 40 MB declared each = 8 GB total from a tiny file.
    expect(() => assertZipWithinBounds(zipDeclaring(40 * 1024 * 1024, 200))).toThrow(ZipBombError);
  });
});
