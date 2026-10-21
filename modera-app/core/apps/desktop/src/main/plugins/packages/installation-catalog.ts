import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { verifyPluginInstallation } from "./offline-installation";

const catalog = z
  .object({
    format: z.literal(2),
    plugins: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
  })
  .strict();

/** Account-owned installation selection. Authorization and runtime stop belong to its caller. */
export class PluginInstallationCatalog {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  async list(): Promise<Record<string, string>> {
    try {
      return catalog.parse(
        JSON.parse(await readFile(join(this.root, "installed.json"), "utf8")),
      ).plugins;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }
  private write<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.catch(() => {});
    return next;
  }
  private async save(plugins: Record<string, string>) {
    await mkdir(this.root, { recursive: true });
    const pending = join(this.root, `.selection-${randomUUID()}.json`);
    try {
      await writeFile(
        pending,
        JSON.stringify({ format: 2, plugins }, null, 2) + "\n",
        { flag: "wx" },
      );
      await rename(pending, join(this.root, "installed.json"));
    } finally {
      await rm(pending, { force: true });
    }
  }
  async select(
    id: string,
    generation: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(generation))
      throw new Error("Invalid installation generation");
    await this.write(async () => {
      signal.throwIfAborted();
      const verified = await verifyPluginInstallation(
        join(this.root, generation),
        generation,
      );
      if (verified.receipt.id !== id)
        throw new Error("Plugin selection identity mismatch");
      if (!verified.ready)
        throw new Error(
          "Plugin dependency scripts require preparation approval",
        );
      const selected = await this.list();
      signal.throwIfAborted();
      await this.save({ ...selected, [id]: generation });
    });
  }
  async remove(id: string, signal: AbortSignal): Promise<void> {
    await this.write(async () => {
      signal.throwIfAborted();
      const selected = await this.list();
      delete selected[id];
      signal.throwIfAborted();
      await this.save(selected);
    });
  }
  async current(id: string) {
    const generation = (await this.list())[id];
    if (!generation) return undefined;
    const verified = await verifyPluginInstallation(
      join(this.root, generation),
      generation,
    );
    if (verified.receipt.id !== id)
      throw new Error("Selected plugin identity mismatch");
    return verified;
  }
}
