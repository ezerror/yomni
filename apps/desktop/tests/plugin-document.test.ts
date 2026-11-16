import { expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  serve: undefined as undefined | ((request: Request) => Promise<Response>),
}));
vi.mock("electron", () => ({
  BrowserWindow: {
    fromWebContents: (sender: { host: boolean }) => (sender.host ? {} : null),
  },
  ipcMain: {
    handle: (name: string, fn: (...args: any[]) => any) =>
      mocks.handlers.set(name, fn),
  },
  protocol: {
    handle: (_scheme: string, fn: (request: Request) => Promise<Response>) => {
      mocks.serve = fn;
    },
  },
}));
import { registerDocumentProtocol } from "../src/main/plugin-surfaces/document-protocol";
it("serves complete ephemeral documents without a quota and clears them on navigation", async () => {
  registerDocumentProtocol({} as never);
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    host: true,
    mainFrame: {},
  });
  const event = { sender, senderFrame: sender.mainFrame };
  const create = mocks.handlers.get("surfaces:document")!;
  expect(() => create({ ...event, senderFrame: {} }, "x")).toThrow(
    "Host renderer",
  );
  const content = "x".repeat(262145);
  const large = create(event, content);
  expect(await (await mocks.serve!(new Request(large))).text()).toBe(content);
  for (let i = 0; i < 32; i++)
    expect(
      (await mocks.serve!(new Request(create(event, "document")))).status,
    ).toBe(200);
  const url = create(event, "<script>plugin()</script>");
  const response = await mocks.serve!(new Request(url));
  expect(await response.text()).toContain("plugin()");
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "sandbox allow-scripts",
  );
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "connect-src 'none'",
  );
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "media-src http://127.0.0.1:*",
  );
  mocks.handlers.get("surfaces:release-document")!(
    { sender: { ...sender, id: 2 }, senderFrame: sender.mainFrame },
    url,
  );
  expect((await mocks.serve!(new Request(url))).status).toBe(200);
  sender.emit("did-start-navigation", {}, "app", false, true);
  expect((await mocks.serve!(new Request(url))).status).toBe(404);
  const next = create(event, "next");
  mocks.handlers.get("surfaces:release-document")!(event, next);
  expect((await mocks.serve!(new Request(next))).status).toBe(404);
});

it("only declared enabled stages supply draft documents and asset reads revoke on disable", async () => {
  let enabled = true;
  const read = vi.fn(async (path: string) => {
    if (!enabled) throw new Error("Disabled");
    return { body: new TextEncoder().encode(path), mime: "text/javascript" };
  });
  registerDocumentProtocol({
    uiList: () =>
      enabled
        ? [
            {
              id: "stage",
              owner: "owner",
              slot: "yomni.conversation.stage",
              stage: { embedded: true },
              frontend: "main",
            },
          ]
        : [],
    frontend: () => ({ entry: "index.html", read }),
  } as never);
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    host: true,
    mainFrame: {},
  });
  const event = { sender, senderFrame: sender.mainFrame };
  const create = mocks.handlers.get("surfaces:stage-document")!;
  expect(() => create(event, { id: "other", projectId: "p" })).toThrow(
    "unavailable",
  );
  expect(() =>
    create({ ...event, senderFrame: {} }, { id: "stage", projectId: "p" }),
  ).toThrow("Host renderer");
  expect(() =>
    create(event, { id: "stage", projectId: "p", path: "secret" }),
  ).toThrow();
  const url = create(event, { id: "stage", projectId: "p" });
  expect(
    await (
      await mocks.serve!(new Request(url.replace("index.html", "main.js")))
    ).text(),
  ).toBe("main.js");
  expect(
    (
      await mocks.serve!(
        new Request(url.replace("index.html", "%2e%2e%2fsecret")),
      )
    ).status,
  ).toBe(404);
  const preventDefault = vi.fn();
  sender.emit("will-frame-navigate", {
    frame: { url },
    initiator: { url },
    url: "https://example.com/leak",
    preventDefault,
  });
  expect(preventDefault).toHaveBeenCalled();
  enabled = false;
  expect((await mocks.serve!(new Request(url))).status).toBe(404);
  expect(() => create(event, { id: "stage", projectId: "p" })).toThrow(
    "unavailable",
  );
});
