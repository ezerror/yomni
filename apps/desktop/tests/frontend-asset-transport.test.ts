import { expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  handlers: new Map<string, (request: Request) => Promise<Response>>(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "" },
  BrowserWindow: {},
  WebContentsView: class {
    webContents = { setWindowOpenHandler() {}, on() {} };
    setVisible() {}
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      on() {},
      webRequest: { onBeforeRequest() {} },
      protocol: {
        handle: async (
          scheme: string,
          handler: (request: Request) => Promise<Response>,
        ) => {
          native.handlers.set(scheme, handler);
        },
      },
    }),
  },
}));
import { createFrontendView } from "../src/main/plugin-surfaces/create-frontend-view";
it("serves concurrent frontend resources and route data without request-count or byte quotas", async () => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const route = vi.fn(
    async (_path: string, _method: string, input: unknown) => ({
      input,
      content: "x".repeat(100_001),
    }),
  );
  const { url } = await createFrontendView("example.assets", "", {
    entry: "index.html",
    read: async (path) => {
      if (path === "bundle.js") await waiting;
      return {
        body: new Uint8Array(path === "bundle.js" ? 3 * 1024 * 1024 : 1),
        mime: "text/javascript",
      };
    },
    route,
  });
  const request = native.handlers.get("yomni-plugin-ui")!;
  const bundles = Array.from({ length: 12 }, () =>
    request(new Request(new URL("bundle.js", url))),
  );
  release();
  for (const response of await Promise.all(bundles)) {
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBe(3 * 1024 * 1024);
  }
  for (let i = 0; i < 300; i++)
    expect((await request(new Request(new URL(`${i}.js`, url)))).status).toBe(
      200,
    );
  const input = { text: "data".repeat(5000) };
  const routes = await Promise.all(
    Array.from({ length: 12 }, () =>
      request(
        new Request(new URL("__yomni_api__/echo", url), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }),
      ),
    ),
  );
  for (const response of routes) {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      input,
      content: "x".repeat(100_001),
    });
  }
  expect(route).toHaveBeenCalledTimes(12);
});
