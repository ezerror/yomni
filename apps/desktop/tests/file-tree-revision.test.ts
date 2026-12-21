import { expect, test, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileWatchService } from "../src/main/plugins/files/file-watch-service";

test.runIf(["win32", "darwin"].includes(process.platform))("tree revisions include git refs and discard closed or evicted watchers", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-revision-"));
  const service = new FileWatchService();
  const owner = new AbortController();
  const signal = new AbortController().signal;
  const read = (key = "repo", lifetime = owner.signal) => service.treeRevision(key, root, signal, lifetime);
  try {
    await mkdir(join(root, ".git"));
    const first = await read();
    expect(await read()).toBe(first);
    await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/test");
    await vi.waitFor(async () => expect(await read()).not.toBe(first));
    const second = await read();
    for (let i = 0; i < 8; i++) await read(String(i));
    expect(await read()).not.toBe(second);
    const third = await read();
    owner.abort();
    await expect(read()).rejects.toThrow();
    const fourth = await read("repo", signal);
    expect(fourth).not.toBe(third);
    service.close();
    expect(await read("repo", signal)).not.toBe(fourth);
  } finally {
    service.close();
    await rm(root, { recursive: true, force: true });
  }
});
