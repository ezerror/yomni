import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { frontendAssets } from "../src/main/plugins/frontend-assets";
import {
  actionSchema,
  assetPath,
  surfaceRequestSchema,
} from "../src/main/plugin-surfaces/policy";

import { AgentPluginRuntime as PluginRuntime } from "@yomni/agent-host";
import { ToolRegistry } from "@yomni/tool-runtime";

const manifest = parsePluginManifest({
  apiVersion: 1,
  id: "example.ui",
  name: "UI",
  version: "1",
  main: "index.cjs",
  permissions: [],
  frontends: { main: { root: "ui", entry: "index.html" } },
});
it("frontend manifest paths and IPC bindings reject authority injection", () => {
  expect(() =>
    parsePluginManifest({
      ...manifest,
      frontends: { main: { root: "../secrets", entry: "index.html" } },
    }),
  ).toThrow();
  expect(() =>
    surfaceRequestSchema.parse({
      id: "example.ui.panel",
      sessionId: "1",
      locale: "en",
      action: { id: "approve" },
    }),
  ).toThrow();
  expect(() =>
    actionSchema.parse({ id: "save", sessionId: "another-session" }),
  ).toThrow();
  expect(assetPath("yomni-plugin-ui://one/main.js", "yomni-plugin-ui://one")).toBe(
    "main.js",
  );
  for (const url of [
    "https://remote.example/main.js",
    "yomni-plugin-ui://two/main.js",
    "yomni-plugin-ui://one/%2e%2e%2fsecret.js",
    "yomni-plugin-ui://one/%5csecret.js",
  ])
    expect(() => assetPath(url, "yomni-plugin-ui://one")).toThrow();
});
it("complete frontend assets are served only from their declared root", async () => {
  const root = await mkdtemp(join(tmpdir(), "df-frontend-"));
  try {
    await mkdir(join(root, "ui"));
    await writeFile(join(root, "ui/index.html"), "<main>hello</main>");
    await writeFile(join(root, "ui/tutorial.gif"), Buffer.from("GIF89a"));
    await writeFile(join(root, "ui/background.webp"), Buffer.from("RIFFwebp"));
    await writeFile(join(root, "ui/clip.mp4"), Buffer.from("video"));
    await mkdir(join(root, "ui/fonts"));
    await writeFile(join(root, "ui/fonts/inter.ttf"), Buffer.from("font"));
    await writeFile(join(root, "ui/fonts/geist.woff2"), Buffer.from("font"));
    await writeFile(join(root, "backend.js"), "SECRET");
    await writeFile(join(root, "ui/secrets.json"), "SECRET");
    await writeFile(
      join(root, "ui/huge.js"),
      Buffer.alloc(4 * 1024 * 1024 + 1),
    );
    const read = frontendAssets(root, manifest);
    expect((await read("main", "index.html")).mime).toBe("text/html");
    expect((await read("main", "tutorial.gif")).mime).toBe("image/gif");
    expect((await read("main", "background.webp")).mime).toBe("image/webp");
    expect((await read("main", "clip.mp4")).mime).toBe("video/mp4");
    expect((await read("main", "fonts/inter.ttf")).mime).toBe("font/ttf");
    expect((await read("main", "fonts/geist.woff2")).mime).toBe("font/woff2");
    for (const path of ["../backend.js", "secrets.json", "C:/secret.js"])
      await expect(read("main", path)).rejects.toThrow();
    expect((await read("main", "huge.js")).body.byteLength).toBe(
      4 * 1024 * 1024 + 1,
    );
    await expect(read("unknown", "index.html")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("runtime rejects undeclared frontend and preserves ordinary contributions", async () => {
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "unused",
  );
  runtime.add({
    manifest,
    load: async () => ({
      activate: async () => ({
        ui: [
          {
            id: "example.ui.panel",
            slot: "yomni.ui.panel",
            frontend: "undeclared",
            requiredPermissions: [],
            render: async () => ({ title: "bad", children: [] }),
          },
        ],
      }),
    }),
  });
  await runtime.reconcile(new Set([manifest.id]));
  expect(runtime.list()[0]?.state).toBe("error");
  expect(runtime.ui.list("p")).toEqual([]);
  await runtime.close();
});
