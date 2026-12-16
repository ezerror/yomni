/** Memory-only scrollback while a retained terminal has no attached desktop. */
export class PtyReplay {
  private readonly chunks: { data: string; cols: number; rows: number }[] = [];
  private length = 0;
  base = 0;

  constructor(private readonly limit = 1_000_000) {}

  get end() {
    return this.base + this.length;
  }
  append(data: string, cols = 100, rows = 30) {
    if (!data) return;
    const last = this.chunks.at(-1);
    if (
      last &&
      last.cols === cols &&
      last.rows === rows &&
      last.data.length + data.length <= 8192
    )
      last.data += data;
    else this.chunks.push({ data, cols, rows });
    this.length += data.length;
    this.clearThrough(this.end - this.limit);
  }
  clearThrough(cursor: number) {
    while (this.chunks.length && this.base < cursor) {
      const first = this.chunks[0]!;
      const count = Math.min(cursor - this.base, first.data.length);
      this.length -= count;
      this.base += count;
      if (count === first.data.length) this.chunks.shift();
      else first.data = first.data.slice(count);
    }
    if (this.base > 0 && /^[\uDC00-\uDFFF]/.test(this.chunks[0]?.data ?? "")) {
      this.base++;
      this.length--;
      this.chunks[0]!.data = this.chunks[0]!.data.slice(1);
      if (!this.chunks[0]!.data) this.chunks.shift();
    }
  }

  drainTo(write: (data: string, cols: number, rows: number) => void) {
    for (const chunk of this.chunks) write(chunk.data, chunk.cols, chunk.rows);
  }
}
