import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultConfig,
  type MemoryConfig,
  type Source,
  type TransferReceipt,
} from "./types.ts";

export class Store {
  config: MemoryConfig = { ...defaultConfig };
  sources: Record<string, Source> = {};
  transfers: Record<string, TransferReceipt> = {};
  private writes: Promise<void> = Promise.resolve();
  constructor(readonly directory: string) {}
  async load() {
    try {
      const value = JSON.parse(
        await readFile(join(this.directory, "memory.json"), "utf8"),
      );
      if (value.version !== 1 || !value.sources || !value.config)
        throw new Error("Invalid memory state");
      this.config = { ...defaultConfig, ...value.config };
      this.sources = value.sources;
      this.transfers = value.transfers ?? {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  save() {
    const json = JSON.stringify({
      version: 1,
      config: this.config,
      sources: this.sources,
      transfers: this.transfers,
    });
    const write = this.writes
      .catch(() => {})
      .then(async () => {
        await mkdir(this.directory, { recursive: true });
        const path = join(this.directory, "memory.json");
        await writeFile(`${path}.tmp`, json, "utf8");
        await rename(`${path}.tmp`, path);
      });
    this.writes = write;
    return write;
  }
}
