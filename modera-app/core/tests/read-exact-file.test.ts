import { describe, expect, it } from "vitest";
import { readExactFile } from "../apps/desktop/src/main/infrastructure/read-exact-file";

function reader(data: Buffer, chunkSize: number) {
  return {
    async read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ) {
      const bytesRead = Math.min(chunkSize, length, data.length - position);
      if (bytesRead > 0)
        data.copy(buffer, offset, position, position + bytesRead);
      return { bytesRead };
    },
  };
}

describe("readExactFile", () => {
  it("joins short reads without silently truncating an attachment", async () => {
    const data = Buffer.from("chunked attachment");
    await expect(
      readExactFile(reader(data, 3), data.length, "changed"),
    ).resolves.toEqual(data);
  });

  it("rejects a file truncated after its size was observed", async () => {
    await expect(
      readExactFile(reader(Buffer.from("short"), 8), 10, "changed"),
    ).rejects.toThrow("changed");
  });

  it("rejects a file grown after its size was observed", async () => {
    await expect(
      readExactFile(reader(Buffer.from("extra"), 2), 4, "changed"),
    ).rejects.toThrow("changed");
  });
});
