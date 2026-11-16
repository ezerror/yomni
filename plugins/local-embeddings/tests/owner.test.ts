import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { LocalEmbeddingsOwner } from "../src/owner";
import { LocalEmbeddingWorker } from "../src/embedding-worker";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "yomni-local-embedding-owner-"));
  cleanups.push(async () => {
    const part = relative(tmpdir(), path);
    if (!part || part.startsWith("..") || isAbsolute(part))
      throw new Error("Unsafe cleanup");
    await rm(path, { recursive: true, force: true });
  });
  return path;
}
const model = "BAAI/bge-base-en-v1.5";
const task = (signal = new AbortController().signal) => ({
  signal,
  update: vi.fn(),
});
const fakeWorker = () => ({
  start: vi.fn(async () => {}),
  embed: vi.fn(async (texts: readonly string[]) => texts.map(() => [0.1, 0.2])),
  stop: vi.fn(async () => {}),
});

describe("local embedding resource owner", () => {
  it("owns persistent installation/enabled state, and restart does not start a worker", async () => {
    const root = await directory();
    const factory = vi.fn(fakeWorker);
    const owner = new LocalEmbeddingsOwner(
      root,
      new AbortController().signal,
      () => {},
      factory,
    );
    cleanups.push(() => owner.close());
    expect((await owner.list()).find((row) => row.id === model)).toMatchObject({
      installed: false,
      enabled: false,
    });
    const install = task();
    await owner.install(model, install);
    expect(
      install.update.mock.calls.map(([progress]) => progress.message),
    ).toEqual([
      "Preparing local embedding runtime and downloading model files",
      "Verifying local embedding model",
    ]);
    expect(
      install.update.mock.calls.every(
        ([progress]) => progress.total === undefined,
      ),
    ).toBe(true);
    await owner.setEnabled(model, false);
    await owner.close();
    const restartedFactory = vi.fn(fakeWorker);
    const restarted = new LocalEmbeddingsOwner(
      root,
      new AbortController().signal,
      () => {},
      restartedFactory,
    );
    cleanups.push(() => restarted.close());
    expect(
      (await restarted.list()).find((row) => row.id === model),
    ).toMatchObject({ installed: true, enabled: false });
    expect(restartedFactory).not.toHaveBeenCalled();
    await restarted.setEnabled(model, true);
    expect(
      await restarted.embed(model, ["hello"], new AbortController().signal),
    ).toEqual([[0.1, 0.2]]);
    expect(restartedFactory).toHaveBeenCalledTimes(1);
  });
  it("deduplicates an install, rolls back a failed probe and permits retry", async () => {
    const root = await directory();
    let ready!: () => void;
    const first = fakeWorker();
    first.start.mockImplementation(
      () =>
        new Promise((resolve) => {
          ready = resolve;
        }),
    );
    first.embed.mockRejectedValueOnce(new Error("probe failed"));
    const create = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockImplementation(fakeWorker);
    const owner = new LocalEmbeddingsOwner(
      root,
      new AbortController().signal,
      () => {},
      create,
    );
    cleanups.push(() => owner.close());
    const a = owner.install(model, task());
    const b = owner.install(model, task());
    expect(a).toBe(b);
    const settled = Promise.allSettled([a, b]);
    await vi.waitFor(() => expect(ready).toBeTypeOf("function"));
    expect(
      (await owner.list()).find((row) => row.id === model)?.installing,
    ).toBe(true);
    ready();
    expect((await settled).every((value) => value.status === "rejected")).toBe(
      true,
    );
    expect(first.stop).toHaveBeenCalledTimes(1);
    expect((await owner.list()).find((row) => row.id === model)).toMatchObject({
      installed: false,
      installing: false,
    });
    await owner.install(model, task());
    expect(create).toHaveBeenCalledTimes(2);
  });
  it("activation cancellation waits for worker exit and never commits an incomplete installation", async () => {
    const root = await directory();
    const activation = new AbortController();
    let rejectStart!: (error: Error) => void;
    let exited!: () => void;
    const worker = fakeWorker();
    worker.start.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectStart = reject;
        }),
    );
    const exit = new Promise<void>((resolve) => {
      exited = resolve;
    });
    worker.stop.mockImplementation(async () => {
      rejectStart(new Error("stopped"));
      await exit;
    });
    const owner = new LocalEmbeddingsOwner(
      root,
      activation.signal,
      () => {},
      () => worker,
    );
    cleanups.push(() => owner.close());
    const pending = owner.install(model, task()).catch((error) => error);
    await vi.waitFor(() => expect(rejectStart).toBeTypeOf("function"));
    activation.abort();
    let closed = false;
    const closing = owner.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closed).toBe(false);
    exited();
    await closing;
    expect(await pending).toBeInstanceOf(Error);
    await expect(
      readFile(join(root, "installed.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("owned embedding process protocol", () => {
  function processWorker(script: string) {
    const child = spawn(process.execPath, ["-e", script], {
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: "pipe",
    });
    const worker = new LocalEmbeddingWorker(model, "unused-cache", () => child);
    cleanups.push(() => worker.stop());
    return { child, worker };
  }
  it("keeps another inference alive when one request is cancelled and awaits process exit", async () => {
    const { child, worker } = processWorker(
      `console.log(JSON.stringify({ready:true}));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);setTimeout(()=>console.log(JSON.stringify({id:r.id,vectors:r.texts.map(()=>[1,2])})),80)});`,
    );
    await worker.start();
    const cancel = new AbortController();
    const first = worker.embed(["one"], cancel.signal).catch((error) => error);
    const second = worker.embed(["two"], new AbortController().signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    cancel.abort(new Error("request cancelled"));
    expect(await first).toMatchObject({ message: "request cancelled" });
    expect(await second).toEqual([[1, 2]]);
    expect(child.exitCode).toBeNull();
    await worker.stop();
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(worker.stop()).toBe(worker.stop());
  });
  it("terminates an initializing process and rejects all readiness waiters", async () => {
    const { child, worker } = processWorker("setInterval(()=>{},1000)");
    const ready = worker.start().catch((error) => error);
    await worker.stop();
    expect(await ready).toBeInstanceOf(Error);
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });
  it("rejects malformed vectors from an actual protocol process", async () => {
    const { worker } = processWorker(
      `console.log(JSON.stringify({ready:true}));require('node:readline').createInterface({input:process.stdin}).on('line',line=>console.log(JSON.stringify({id:JSON.parse(line).id,vectors:[[1],[1,2]]})));`,
    );
    await expect(
      worker.embed(["one", "two"], new AbortController().signal),
    ).rejects.toThrow("invalid vectors");
  });
});
