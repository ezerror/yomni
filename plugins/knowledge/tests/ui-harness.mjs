import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";
import { createRequire } from "node:module";

export async function startKnowledgeUi(seed, options = {}) {
  const require = createRequire(import.meta.url);
  const markdown = await build({
    entryPoints: [require.resolve("@yomni/ui/markdown.css")],
    bundle: true,
    write: false,
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
    logLevel: "silent",
  });
  const driver = await build({
    entryPoints: ["tests/browser-host.tsx"],
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    external: ["/index.js"],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const bundle = await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  const { activate } = await import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
  const root = await mkdtemp(join(tmpdir(), "knowledge-filesystem-ui-"));
  const listeners = new Set();
  let locale = options.locale ?? "zh-CN";
  let failSave = false,
    saveDelay = 0,
    theme = "light",
    saveCount = 0,
    indexFailure = false;
  const plugin = await activate({
    storagePath: root,
    invalidateUi() {
      for (const res of listeners) res.write("data: changed\n\n");
    },
    models: {
      listEmbeddings: async () => [
        { id: "example/vector", label: "vector", provider: "Example" },
      ],
      embed: async (_model, texts) => {
        if (options.embed) return options.embed(_model, texts);
        if (indexFailure) throw Error("fixture embedding failure");
        return texts.map((text) => (/风铃|验收/.test(text) ? [1, 0] : [0, 1]));
      },
    },
  });
  const ui = plugin.renderers[0],
    context = { projectId: "project-a", signal: new AbortController().signal };
  const act = async (id, value, ctx = context) => {
    await ui.act(
      {
        id,
        ...(value === undefined
          ? {}
          : {
              value: typeof value === "string" ? value : JSON.stringify(value),
            }),
      },
      ctx,
    );
    return (await ui.render({}, ctx)).data;
  };
  const colors = () =>
    theme === "light"
      ? {
          page: "#ffffff",
          card: "#fafafa",
          control: "#ffffff",
          ink: "#202124",
          muted: "#71747a",
          line: "#e6e7e9",
          soft: "#f4f5f6",
          accent: "#f56624",
        }
      : {
          page: "#18191d",
          card: "#1e2025",
          control: "#25272f",
          ink: "#e8e9ed",
          muted: "#a2a7b3",
          line: "#353840",
          soft: "#292c33",
          accent: "#f56624",
        };
  const snapshot = async () => ({
    locale,
    theme: { mode: theme, colors: colors() },
    view: await ui.render({}, context),
  });
  if (seed) await seed({ act, snapshot, plugin, context });
  const server = createServer(async (req, res) => {
    try {
      if (req.url === "/") {
        res.setHeader("content-type", "text/html");
        res.end(
          '<!doctype html><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div><script type="module" src="/host-test.js"></script>',
        );
        return;
      }
      if (req.url === "/host-test.js") {
        res.setHeader("content-type", "text/javascript");
        res.end(
          "globalThis.__testMarkdownCss=" +
            JSON.stringify(markdown.outputFiles[0].text) +
            ";\n" +
            driver.outputFiles[0].text,
        );
        return;
      }
      if (req.url === "/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        res.write(": connected\n\n");
        listeners.add(res);
        req.on("close", () => listeners.delete(res));
        return;
      }
      if (req.url === "/snapshot" || req.url === "/action") {
        if (req.url === "/action") {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const input = JSON.parse(Buffer.concat(chunks).toString());
          if (input.id === "save") {
            saveCount++;
            if (saveDelay)
              await new Promise((done) => setTimeout(done, saveDelay));
            if (failSave) throw Error("fixture save failure");
          }
          await ui.act(input, context);
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(await snapshot()));
        return;
      }
      const path = resolve(
        "dist/ui",
        req.url === "/" ? "index.html" : "." + decodeURIComponent(req.url),
      );
      if (
        !path.startsWith(resolve("dist/ui") + "/") &&
        !path.startsWith(resolve("dist/ui") + "\\")
      )
        throw Error("Unknown path");
      res.setHeader(
        "content-type",
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".woff2": "font/woff2",
        }[extname(path)] ?? "application/octet-stream",
      );
      res.end(await readFile(path));
    } catch (error) {
      res.statusCode = 400;
      res.end(JSON.stringify({ message: error.message }));
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    }),
    errors = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    let changed, themeChanged;
    const events = new EventSource("/events");
    events.onmessage = () => changed?.();
    window.testRefresh = () => changed?.();
    window.testTheme = (value) => themeChanged?.(value);
    window.yomniPlugin = {
      ready: async () => {},
      snapshot: async () => (await fetch("/snapshot")).json(),
      onChanged: (fn) => {
        changed = fn;
        return () => {
          changed = undefined;
        };
      },
      onThemeChanged: (fn) => {
        themeChanged = fn;
        return () => {};
      },
      action: async (id, value) => {
        const r = await fetch("/action", {
          method: "POST",
          body: JSON.stringify({ id, value }),
        });
        const body = await r.json();
        if (!r.ok) throw Error(body.message);
        return body;
      },
      openSettings: async () => {},
      readAsset: async (path) => {
        const response = await fetch("/" + path);
        if (!response.ok) throw Error("Asset unavailable");
        return {
          bytes: new Uint8Array(await response.arrayBuffer()),
          mime: response.headers.get("content-type"),
        };
      },
      saveFile: async ({ name, bytes }) => {
        const url = URL.createObjectURL(new Blob([bytes]));
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
      },
    };
  });
  await page.goto("http://127.0.0.1:" + server.address().port);
  return {
    page,
    plugin,
    ui,
    context,
    root,
    act,
    snapshot,
    errors,
    failSave: (value) => {
      failSave = value;
    },
    saveDelay: (value) => {
      saveDelay = value;
    },
    saveCount: () => saveCount,
    failIndex: (value) => {
      indexFailure = value;
    },
    setLocale: (value) => {
      locale = value;
      for (const res of listeners) res.write("data: changed\n\n");
    },
    setTheme: async (value) => {
      theme = value;
      await page.evaluate((next) => window.testTheme(next), {
        mode: value,
        colors: colors(),
      });
    },
    close: async () => {
      await browser.close();
      for (const res of listeners) res.end();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await rm(root, { recursive: true, force: true });
    },
  };
}
