import { crc32 } from "node:zlib";
import type { MemoryRow } from "./types.ts";

/** Two uncompressed UTF-8 entries; the archive never includes the original conversation. */
export function factArchive(
  sourceBank: string,
  document: string,
  fact: MemoryRow,
) {
  const unit = {
    text: fact.text,
    fact_type: fact.type,
    chunk_index: 0,
    ...(fact.date ? { mentioned_at: fact.date } : {}),
    entities: fact.entities,
    observation_scopes: "shared",
  };
  const entries = [
    ["manifest.json", { schema_version: 1, source_bank_id: sourceBank }],
    [
      `documents/${document}.json`,
      {
        id: document,
        original_text: fact.text,
        chunks: [{ chunk_index: 0, chunk_text: fact.text }],
        facts: [unit],
      },
    ],
  ] as const;
  const records: Buffer[] = [];
  const catalog: Buffer[] = [];
  let offset = 0;
  for (const [path, entry] of entries) {
    const name = Buffer.from(path);
    const data = Buffer.from(JSON.stringify(entry));
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    records.push(local, name, data);
    catalog.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(catalog);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(entries.length, 8);
  footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(directory.length, 12);
  footer.writeUInt32LE(offset, 16);
  return new File(
    [Buffer.concat([...records, directory, footer])],
    "memory.zip",
    {
      type: "application/zip",
    },
  );
}
