import { expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Script } from "node:vm";
import { resolveConfig } from "electron-vite";
import { build } from "vite";

it("builds each real sandbox preload as one CJS file and boots the application without local require support", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-sandbox-preloads-"));
  const mode = process.env.NODE_ENV;
  try {
    const { config } = await resolveConfig(
      {
        configFile: resolve("electron.vite.config.ts"),
        ignoreConfigWarning: true,
      },
      "build",
    );
    await build({
      ...config.preload,
      logLevel: "silent",
      build: { ...config.preload.build, outDir: root, emptyOutDir: true },
    });
    const expected = Object.keys(config.preload.build.rollupOptions.input)
      .map((name) => `${name}.cjs`)
      .sort();
    expect((await readdir(root)).sort()).toEqual(expected);
    for (const file of expected)
      new Script(await readFile(join(root, file), "utf8"), { filename: file });
    const published = new Map();
    const invoke = vi.fn(async (channel) => ({ channel }));
    const electron = {
      contextBridge: {
        exposeInMainWorld: (name, api) => published.set(name, api),
      },
      ipcRenderer: { on() {}, removeListener() {}, send() {}, invoke },
    };
    const script = new Script(
      await readFile(join(root, "application.cjs"), "utf8"),
      { filename: "application.cjs" },
    );
    script.runInNewContext({
      require(id) {
        if (id !== "electron") throw new Error(`Sandbox cannot load ${id}`);
        return electron;
      },
      window: { addEventListener() {} },
      console,
    });
    const api = published.get("yomniPlatform");
    expect(typeof api.services.call).toBe("function");
    await api.window.state();
    expect(invoke).toHaveBeenCalledWith("yomni.application.window", {
      operation: "state",
    });
  } finally {
    if (mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = mode;
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
