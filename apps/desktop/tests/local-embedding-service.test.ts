import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalEmbeddingService } from "../src/main/services/local-embedding-service";
import type { TaskContext } from "@anypal/contracts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "pal-embedding-catalog-"));
  directories.push(path);
  return path;
}
const newModel = "BAAI/bge-base-en-v1.5";
const worker = () => ({
  start: vi.fn(async () => {}),
  embed: vi.fn(async (texts: readonly string[]) => texts.map(() => [0.1, 0.2])),
  stop: vi.fn(),
});

describe("local embedding catalog and installation", () => {
  it("makes the full catalog available offline and preserves existing enabled bindings", async () => {
    const root = await directory();
    await writeFile(
      join(root, "installed.json"),
      JSON.stringify(["BAAI/bge-small-zh-v1.5"]),
    );
    const create = vi.fn(worker);
    const service = new LocalEmbeddingService(root, undefined, create);
    const models = await service.list();
    expect(models.find((model) => model.id === newModel)).toMatchObject({
      installed: false,
      enabled: false,
    });
    expect(
      models.find((model) => model.id === "BAAI/bge-small-zh-v1.5"),
    ).toMatchObject({ installed: true, enabled: true });
    expect(create).not.toHaveBeenCalled();
    await service.install(newModel);
    expect(
      (await service.list()).find((model) => model.id === newModel),
    ).toMatchObject({ installed: true, enabled: true });
    service.close();
    expect(
      (await new LocalEmbeddingService(root).list()).find(
        (model) => model.id === newModel,
      )?.enabled,
    ).toBe(true);
  });

  it("deduplicates downloads and does not mark a failed inference as installed", async () => {
    const root = await directory();
    let release!: () => void;
    const failed = worker();
    failed.start.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    failed.embed.mockRejectedValueOnce(new Error("download failed"));
    const create = vi
      .fn()
      .mockReturnValueOnce(failed)
      .mockImplementation(worker);
    const service = new LocalEmbeddingService(root, undefined, create);
    const first = service.install(newModel);
    const second = service.install(newModel);
    const result = Promise.allSettled([first, second]);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(
      (await service.list()).find((model) => model.id === newModel)?.installing,
    ).toBe(true);
    release();
    expect((await result).every((value) => value.status === "rejected")).toBe(
      true,
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(
      (await service.list()).find((model) => model.id === newModel)?.installed,
    ).toBe(false);
    await service.install(newModel);
    expect(create).toHaveBeenCalledTimes(2);
    service.close();
  });

  it("stops installation through the shared task cancellation signal", async () => {
    const root = await directory();
    const abort = new AbortController();
    const current = worker();
    current.start.mockImplementation(async () => {
      abort.abort();
    });
    const runTask = vi.fn(
      async (_title: string, run: (task: TaskContext) => Promise<void>) => {
        await run({ signal: abort.signal, update: () => {} });
      },
    );
    const service = new LocalEmbeddingService(root, runTask, () => current);
    await expect(service.install(newModel)).rejects.toThrow();
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(current.stop).toHaveBeenCalled();
    expect(
      (await service.list()).find((model) => model.id === newModel),
    ).toMatchObject({ installed: false, installing: false });
    service.close();
  });
});
