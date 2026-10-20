import { BrowserExtensionInstallError } from "../apps/desktop/src/main/web-preview/browser-extension-errors";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import {
  PageChromeStore,
  chromeStoreDetailId,
  isChromeStoreUrl,
} from "../apps/desktop/src/main/web-preview/page-chrome-store";

const id = "a".repeat(32);
function fixture() {
  const contents = Object.assign(new EventEmitter(), {
    url: `https://chromewebstore.google.com/detail/fixture/${id}`,
    mainFrame: {
      url: `https://chromewebstore.google.com/detail/fixture/${id}`,
    },
    getURL() {
      return this.url;
    },
    isDestroyed: () => false,
    ipc: { handle: vi.fn() },
    send: vi.fn(),
  });
  const items = [
    {
      id,
      name: "Fixture",
      version: "1",
      description: "",
      enabled: true,
      permissions: ["storage"],
    },
  ];
  const host = {
    assert: vi.fn(),
    list: vi.fn(async () => items),
    changed: vi.fn(),
    install: vi.fn(
      async (
        _id: string,
        signal: AbortSignal,
        approve: (manifest: Record<string, unknown>) => Promise<boolean>,
      ) => {
        if (
          !(await approve({
            name: "Verified download",
            permissions: ["tabs"],
            host_permissions: ["https://example.com/*"],
          }))
        )
          throw new Error("cancelled");
        signal.throwIfAborted();
      },
    ),
    remove: vi.fn(async () => {}),
    enable: vi.fn(async () => {}),
  };
  const store = new PageChromeStore(contents as unknown as WebContents, host);
  const gesture = () =>
    contents.emit(
      "ipc-message",
      { senderFrame: contents.mainFrame },
      "browser:store-gesture",
    );
  return { contents, host, store, gesture };
}
it("exposes only a genuine HTTPS store origin and detail ID", () => {
  expect(isChromeStoreUrl("https://chromewebstore.google.com.evil.test/")).toBe(
    false,
  );
  expect(isChromeStoreUrl("http://chromewebstore.google.com/")).toBe(false);
  expect(
    chromeStoreDetailId(
      `https://chromewebstore.google.com/detail/fixture/${id}/reviews`,
    ),
  ).toBe(id);
  expect(
    chromeStoreDetailId(`https://chromewebstore.google.com/category/${id}`),
  ).toBeUndefined();
});
it("returns installed state but excludes host paths from management records", async () => {
  const { store } = fixture();
  expect(await store.call({ method: "status", value: { id } })).toBe("enabled");
  expect(await store.call({ method: "list" })).toEqual([
    expect.objectContaining({ id, installType: "normal" }),
  ]);
  expect(await store.call({ method: "list" })).not.toEqual([
    expect.objectContaining({ directory: expect.anything() }),
  ]);
});
it("requires a real gesture and matching detail page before changing extensions", async () => {
  const { store, gesture } = fixture();
  await expect(store.call({ method: "begin", value: { id } })).rejects.toThrow(
    "gesture",
  );
  gesture();
  await expect(
    store.call({ method: "uninstall", value: { id: "b".repeat(32) } }),
  ).rejects.toThrow("gesture");
  await expect(
    store.call({ method: "enable", value: { id, enabled: false } }),
  ).rejects.toThrow();
});
it("confirms verified manifest permissions and waits for completeInstall before activating", async () => {
  const { store, gesture, host } = fixture();
  gesture();
  const begin = store.call({ method: "begin", value: { id } });
  await vi.waitFor(() => expect(store.prompt?.name).toBe("Verified download"));
  expect(store.prompt?.permissions).toEqual(["tabs", "https://example.com/*"]);
  store.respond(store.prompt!.token, true);
  expect(await begin).toBe("");
  expect(host.install).toHaveBeenCalledTimes(1);
  await store.call({ method: "complete", value: { id } });
  await expect(
    store.call({ method: "complete", value: { id } }),
  ).rejects.toThrow("expired");
});
it("cancel and navigation revoke pending installation without activation", async () => {
  const { store, contents, gesture } = fixture();
  gesture();
  const begin = store.call({ method: "begin", value: { id } });
  await vi.waitFor(() => expect(store.prompt).toBeDefined());
  store.respond(store.prompt!.token, false);
  expect(await begin).toBe("user_cancelled");
  await vi.waitFor(() => expect(store.prompt).toBeUndefined());
  await Promise.resolve();
  gesture();
  const another = store.call({ method: "begin", value: { id } });
  await vi.waitFor(() => expect(store.prompt).toBeDefined());
  contents.emit("did-start-navigation", {}, "https://example.com", false, true);
  await expect(another).rejects.toThrow();
  expect(store.prompt).toBeUndefined();
  await expect(
    store.call({ method: "complete", value: { id } }),
  ).rejects.toThrow("expired");
});
it("removal cancellation leaves installed state intact; acceptance dispatches change", async () => {
  const { store, contents, host, gesture } = fixture();
  gesture();
  const cancelled = store.call({ method: "uninstall", value: { id } });
  const rejection = expect(cancelled).rejects.toThrow("cancelled");
  await vi.waitFor(() => expect(store.prompt).toBeDefined());
  store.respond(store.prompt!.token, false);
  await rejection;
  expect(host.remove).not.toHaveBeenCalled();
  gesture();
  const accepted = store.call({ method: "uninstall", value: { id } });
  await vi.waitFor(() => expect(store.prompt).toBeDefined());
  store.respond(store.prompt!.token, true);
  await accepted;
  expect(host.remove).toHaveBeenCalledWith(id);
  expect(contents.send).toHaveBeenCalledWith(
    "browser:store-changed",
    "uninstalled",
    id,
  );
});
it("IPC rejects child frames even when their URL is on the store origin", async () => {
  const { contents } = fixture();
  const receive = contents.ipc.handle.mock.calls[0]![1] as Function;
  expect(
    await receive({ senderFrame: { url: contents.url } }, { method: "list" }),
  ).toMatchObject({ ok: false });
});

it("returns a known package error to the store without exposing internal failure details", async () => {
  const { contents, host, gesture } = fixture();
  host.install.mockRejectedValueOnce(
    new BrowserExtensionInstallError(
      "unpack",
      "扩展解压后超过 256 MB。",
      new Error("private storage path"),
    ),
  );
  const receive = contents.ipc.handle.mock.calls[0]![1] as Function;
  gesture();
  expect(
    await receive(
      { senderFrame: contents.mainFrame },
      { method: "begin", value: { id } },
    ),
  ).toEqual({ ok: false, error: "扩展解压后超过 256 MB。" });
});
