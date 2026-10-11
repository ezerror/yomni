import { afterEach, expect, it, vi } from "vitest";
import {
  fetchModel,
  readModelChunk,
} from "../apps/desktop/src/main/model/model-transport";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("does not retry authentication errors", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response("denied", { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  expect((await fetchModel("https://fixture.test", {})).status).toBe(401);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("retries temporary failures before exposing the response", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("busy", { status: 503 }))
    .mockResolvedValueOnce(new Response("ok"));
  vi.stubGlobal("fetch", fetch);
  expect(await (await fetchModel("https://fixture.test", {})).text()).toBe(
    "ok",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("shares a bounded recovery allowance with callers", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response("busy", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const recovery = {
    limit: 1,
    used: 0,
    tryConsume() {
      if (this.used === this.limit) return false;
      this.used++;
      return true;
    },
    resetAfterSuccess() {
      this.used = 0;
    },
  };
  expect(
    (await fetchModel("https://fixture.test", {}, 5, recovery)).status,
  ).toBe(503);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(recovery.used).toBe(1);
});

it("cancels stalled streams instead of hanging indefinitely", async () => {
  const cancel = vi.fn();
  const reader = new ReadableStream<Uint8Array>({ cancel }).getReader();
  await expect(
    readModelChunk(reader, new AbortController().signal, 10),
  ).rejects.toThrow("MODEL_STREAM_IDLE_TIMEOUT");
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("propagates user cancellation while waiting for a chunk", async () => {
  const controller = new AbortController();
  const reader = new ReadableStream<Uint8Array>().getReader();
  const pending = readModelChunk(reader, controller.signal);
  controller.abort(new Error("user stopped"));
  await expect(pending).rejects.toThrow("user stopped");
});
