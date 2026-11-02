import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { PageChromeStore } from "../src/main/web-preview/page-chrome-store";
it("forwards store requests, replies and document cancellation to the declared plugin handler", async () => {
  const frame = {
    url: "https://chromewebstore.google.com/detail/test/" + "a".repeat(32),
  };
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    getURL: () => frame.url,
    isDestroyed: () => false,
    ipc: { handle: vi.fn() },
    send: vi.fn(),
  });
  const dispatch = vi.fn(
    async (_input: unknown, _signal: AbortSignal) => "plugin result",
  );
  const store = new PageChromeStore(
    contents as unknown as WebContents,
    { assert() {}, dispatch, changed() {} },
    "native-page",
  );
  contents.emit("ipc-message", { senderFrame: frame }, "browser:store-gesture");
  expect(
    await store.call({ method: "begin", value: { id: "a".repeat(32) } }),
  ).toBe("plugin result");
  expect(dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "extension-store-request",
      instanceId: "native-page",
      documentId: store.documentId,
      gesture: true,
    }),
    expect.any(AbortSignal),
  );
  await store.respond("confirmation", true);
  expect(dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "extension-store-response",
      token: "confirmation",
      confirmed: true,
    }),
    expect.any(AbortSignal),
  );
  const previous = store.documentId;
  const signal = dispatch.mock.calls[0]![1];
  contents.emit("did-start-navigation", {}, "https://example.com", false, true);
  expect(signal.aborted).toBe(true);
  expect(store.documentId).not.toBe(previous);
  expect(dispatch).toHaveBeenLastCalledWith(
    { type: "extension-store-reset", documentId: previous },
    expect.any(AbortSignal),
  );
});
