import assert from "node:assert/strict";
import { test } from "vitest";
import { crc32 } from "node:zlib";
import { readInstallerPayload } from "../tools/distribution/installer-integrity.mjs";

function payload() {
  const data = Buffer.from("application data");
  const nextHeader = Buffer.from("archive inventory");
  const header = Buffer.alloc(32);
  Buffer.from("377abcaf271c0004", "hex").copy(header);
  header.writeBigUInt64LE(BigInt(data.length), 12);
  header.writeBigUInt64LE(BigInt(nextHeader.length), 20);
  header.writeUInt32LE(crc32(nextHeader), 28);
  header.writeUInt32LE(crc32(header.subarray(12)), 8);
  return Buffer.concat([header, data, nextHeader]);
}

test("locates a complete application archive inside an installer", () => {
  const archive = payload();
  assert.deepEqual(
    readInstallerPayload(Buffer.concat([Buffer.from("installer"), archive])),
    archive,
  );
});

test("rejects an interrupted archive whose start header was never finalized", () => {
  const archive = payload();
  archive.fill(0, 8, 32);
  assert.throws(() => readInstallerPayload(archive), /incomplete or corrupt/);
});

test("rejects truncated or corrupt archive metadata", () => {
  const archive = payload();
  assert.throws(
    () => readInstallerPayload(archive.subarray(0, -1)),
    /incomplete or corrupt/,
  );
  archive[archive.length - 1] ^= 1;
  assert.throws(() => readInstallerPayload(archive), /incomplete or corrupt/);
});
