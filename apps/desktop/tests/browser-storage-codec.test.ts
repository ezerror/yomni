import { expect, it } from "vitest";
import { Blob, File } from "node:buffer";
import { browserStorageCodec } from "../src/main/infrastructure/browser-storage-codec";

it("round trips cyclic IndexedDB values, binary buffers, blobs, maps and user-owned keys", async () => {
  const encode = new Function(
    "Blob",
    "File",
    `${browserStorageCodec}; return async value => unpack(JSON.parse(JSON.stringify(await pack(value))));`,
  )(Blob, File);
  const buffer = new Uint8Array([1, 8, 255]).buffer;
  const value: any = {
    text: "pal.user text",
    __yomniBlob: [9],
    date: new Date("2026-11-16T00:00:00Z"),
    map: new Map(),
    set: new Set(),
    bytes: new Uint8Array(buffer),
    buffer,
    view: new DataView(buffer, 1),
    blob: new Blob(["内容 pal.user"], { type: "text/plain" }),
    file: new File(["file"], "pal.txt", { lastModified: 42 }),
    big: 12345678901234567890n,
    sparse: new Array(4),
    notANumber: NaN,
    infinity: Infinity,
    missing: undefined,
  };
  value.self = value;
  value.map.set(value, "same object");
  value.set.add(value);
  value.sparse[3] = value;
  const result = await encode(value);
  expect(result.self).toBe(result);
  expect(result.map.get(result)).toBe("same object");
  expect(result.set.has(result)).toBe(true);
  expect(result.bytes.buffer).toBe(result.buffer);
  expect([...result.bytes]).toEqual([1, 8, 255]);
  expect(result.view.buffer).toBe(result.buffer);
  expect(await result.blob.text()).toBe("内容 pal.user");
  expect(result.file.name).toBe("pal.txt");
  expect(result.file.lastModified).toBe(42);
  expect(result.date.toISOString()).toBe(value.date.toISOString());
  expect(result.sparse[3]).toBe(result);
  expect(0 in result.sparse).toBe(false);
  expect(result.big).toBe(value.big);
  expect(result.notANumber).toBeNaN();
  expect(result.infinity).toBe(Infinity);
  expect(Object.hasOwn(result, "missing")).toBe(true);
  expect(result.__yomniBlob).toEqual([9]);
  expect(result.text).toBe(value.text);
});
