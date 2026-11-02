/** Reads a bounded snapshot from one open file handle, rejecting truncation or growth. */
export async function readExactFile(
  reader: {
    read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ): Promise<{ bytesRead: number }>;
  },
  size: number,
  changedMessage: string,
): Promise<Buffer> {
  const buffer = Buffer.alloc(size + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await reader.read(
      buffer,
      offset,
      buffer.length - offset,
      offset,
    );
    if (!bytesRead) break;
    offset += bytesRead;
  }
  if (offset !== size) throw new Error(changedMessage);
  return buffer.subarray(0, size);
}
