import { crc32 } from "node:zlib";

const signature = Buffer.from("377abcaf271c", "hex");

/** NSIS embeds the application 7z without recompressing it. */
export function readInstallerPayload(installer) {
  let offset = -1;
  while ((offset = installer.indexOf(signature, offset + 1)) !== -1) {
    if (offset + 32 > installer.length) continue;
    const header = installer.subarray(offset, offset + 32);
    if (crc32(header.subarray(12)) !== header.readUInt32LE(8)) continue;
    const nextOffset = header.readBigUInt64LE(12);
    const nextSize = header.readBigUInt64LE(20);
    const end = BigInt(offset + 32) + nextOffset + nextSize;
    if (nextSize === 0n || end > BigInt(installer.length)) continue;
    const nextHeader = installer.subarray(
      offset + 32 + Number(nextOffset),
      Number(end),
    );
    if (crc32(nextHeader) !== header.readUInt32LE(28)) continue;
    return installer.subarray(offset, Number(end));
  }
  throw new Error(
    "Installer application archive is missing, incomplete or corrupt; rebuild in a fresh output directory.",
  );
}
