import { parsePluginPackage } from "@yomni/plugin-host";
import { expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
} from "../../../packages/contracts/src/host-capabilities";
import { lightweightModule } from "../../../packages/plugin-host/src/lightweight";
const example = new URL(
  "../../../packages/create-yomni-plugin/examples/empty-files/",
  import.meta.url,
);
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const binding = (id, active = true) => ({
  active,
  revision: id === "a" ? 1 : 2,
  project: { id },
  session: null,
  workspace: active ? { path: "/" + id } : null,
});
async function page(execute) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        textContent: id === "count" ? "0" : "",
        disabled: false,
        checked: true,
        hidden: false,
        children: [],
        listeners: {},
        replaceChildren(...children) {
          this.children = children;
        },
        addEventListener(name, fn) {
          this.listeners[name] = fn;
        },
      });
    return elements.get(id);
  };
  let listener,
    current = binding("a"),
    removed = false;
  const api = {
    ready: async () => {},
    command: { execute: vi.fn(execute) },
    context: {
      get: async () => current,
      subscribe(fn) {
        listener = fn;
        fn(current);
        return () => {
          removed = true;
        };
      },
    },
    copyText: async () => {},
  };
  const events = {};
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("ui/index.js", example))],
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    logLevel: "silent",
  });
  await runInNewContext(bundle.outputFiles[0].text, {
    yomniPlugin: api,
    window: {
      yomniPlugin: api,
      addEventListener: (name, fn) => {
        events[name] = fn;
      },
    },
    document: {
      getElementById: element,
      createElement: () => ({ textContent: "" }),
    },
  });
  return {
    element,
    api,
    events,
    removed: () => removed,
    change(value) {
      current = value;
      listener(value);
    },
  };
}
it("declares one panel and consumes fs.read without duplicated permissions or a backend", async () => {
  const raw = JSON.parse(
    await readFile(new URL("yomni-manifest.json", example), "utf8"),
  );
  expect(raw.permissions).toBeUndefined();
  expect(raw.main).toBeUndefined();
  const pkg = JSON.parse(
    await readFile(new URL("package.json", example), "utf8"),
  );
  const manifest = parsePluginPackage(pkg, raw).manifest;
  expect(manifest.id).toBe("yomni.empty-files");
  expect(manifest.permissions).toEqual(["yomni.fs.read", "yomni.clipboard.write"]);
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(
    hostCompatibilityIssues(manifest, {
      ...HOST_CAPABILITIES,
      "yomni.plugin.files.commands": 1,
    }).join(" "),
  ).toContain("yomni.plugin.files.commands");
  const result = await lightweightModule(manifest).activate({});
  expect(result.renderers[0]).toMatchObject({
    id: "yomni.empty-files.panel",
    scope: "project",
    commands: ["yomni.fs.read", "yomni.frontend.context", "yomni.frontend.copy-text"],
    requiredPermissions: ["yomni.fs.read", "yomni.clipboard.write"],
  });
});
it("uses command metadata pages, resolves nested names once and skips links and ignored directories", async () => {
  const p = await page(async (id, input) => {
    expect(id).toBe("yomni.fs.read");
    if (input.path === "." && input.offset === 0)
      return {
        entries: [
          { name: "nested", kind: "directory" },
          { name: "node_modules", kind: "directory" },
          { name: "linked", kind: "link" },
        ],
        nextOffset: 3,
      };
    if (input.path === ".")
      return { entries: [{ name: "zero.txt", kind: "file", size: 0 }] };
    expect(input.path).toBe("nested");
    return {
      entries: [
        { name: "empty.txt", kind: "file", size: 0 },
        { name: "full.txt", kind: "file", size: 1 },
      ],
    };
  });
  await vi.waitFor(() =>
    expect(p.element("status").textContent).toBe("扫描完成。"),
  );
  expect(p.element("count").textContent).toBe("2");
  expect(p.element("files").children.map((c) => c.textContent)).toEqual([
    "zero.txt",
    "nested/empty.txt",
  ]);
  expect(p.api.command.execute).toHaveBeenCalledTimes(3);
});
it("drops a suspended project's late result and restores only the current project's data", async () => {
  const old = deferred();
  let first = true;
  const p = await page(async () => {
    if (first) {
      first = false;
      return old.promise;
    }
    return { entries: [{ name: "b.txt", kind: "file", size: 0 }] };
  });
  await vi.waitFor(() =>
    expect(p.api.command.execute).toHaveBeenCalledTimes(1),
  );
  p.change(binding("a", false));
  p.change(binding("b"));
  await vi.waitFor(() =>
    expect(p.element("files").children[0]?.textContent).toBe("b.txt"),
  );
  old.resolve({
    entries: [{ name: "a.txt", kind: "file", size: 0 }],
    nextOffset: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(p.element("workspace").textContent).toBe("/b");
  expect(p.element("files").children.map((c) => c.textContent)).toEqual([
    "b.txt",
  ]);
  expect(p.api.command.execute).toHaveBeenCalledTimes(2);
  p.events.pagehide();
  expect(p.removed()).toBe(true);
});
it("cancel ignores an in-flight page and does not schedule its next page", async () => {
  const pending = deferred();
  const p = await page(() => pending.promise);
  await vi.waitFor(() =>
    expect(p.api.command.execute).toHaveBeenCalledTimes(1),
  );
  p.element("cancel").listeners.click();
  pending.resolve({
    entries: [{ name: "old.txt", kind: "file", size: 0 }],
    nextOffset: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(p.api.command.execute).toHaveBeenCalledTimes(1);
  expect(p.element("count").textContent).toBe("0");
  expect(p.element("status").textContent).toContain("已取消");
});
