import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile as readNativeFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { readFile } from "@yomni/plugin-sdk/workspace-fs";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { editCompositionLayer } from "../src/main/plugins/composition-store";
import { PluginConfigStore } from "../src/main/plugins/plugin-config-store";

vi.mock("yaml", async (original) => {
  const actual = await original<typeof import("yaml")>();
  return { ...actual, parse: vi.fn(actual.parse) };
});
vi.mock("@yomni/plugin-sdk/workspace-fs", async (original) => {
  const actual =
    await original<typeof import("@yomni/plugin-sdk/workspace-fs")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

const directories: string[] = [];
const manifest = parsePluginManifest({
  apiVersion: 1,
  id: "test.config",
  name: "Settings",
  main: "index.cjs",
  version: "1",
  permissions: [],
  config: {
    greeting: { type: "string", default: "hello", title: "Greeting" },
    timeout: { type: "number", default: 30, title: "Timeout" },
  },
});
const layerText = (greeting: string, enabled = true) =>
  stringify({
    version: 1,
    profiles: {
      default: {
        plugins: { [manifest.id]: { config: { greeting } } },
        skills: { example: { enabled } },
      },
    },
  });
async function temporary() {
  const directory = await mkdtemp(join(tmpdir(), "yomni-composition-cache-"));
  directories.push(directory);
  return directory;
}
async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

it("reads every layer each time but parses unchanged text once, with detached documents", async () => {
  const directory = await temporary();
  const file = join(directory, "global.yml");
  const defaultPath = join(directory, "default.yml");
  const overlayPath = join(directory, "overlay.yml");
  await put(file, layerText("global"));
  await put(defaultPath, layerText("base"));
  await put(overlayPath, layerText("overlay"));
  const store = new PluginConfigStore(file, () => manifest, {
    defaultPath,
    overlayPath,
  });
  const projectPath = await store.target("a");
  await put(projectPath, layerText("project", false));
  const first = await store.refresh("a");
  const second = await store.refresh("a");
  expect(parse).toHaveBeenCalledTimes(4);
  expect(readFile).toHaveBeenCalledTimes(8);
  expect(second[0]!.document).not.toBe(first[0]!.document);
  first[0]!.document!.profiles!.default!.plugins![
    manifest.id
  ]!.config!.greeting = "mutated";
  await store.fresh(manifest.id);
  expect(parse).toHaveBeenCalledTimes(4);
  expect(readFile).toHaveBeenCalledTimes(11);
  expect(store.layers(null)[0]!.document).toEqual(second[0]!.document);
  expect(store.read(manifest.id).values.greeting).toBe("overlay");

  const previous = await stat(file);
  const revision = store.read(manifest.id).revision;
  await put(file, layerText("GLOBAL")); // Same byte length, even with the old mtime.
  await utimes(file, previous.atime, previous.mtime);
  await store.fresh(manifest.id);
  expect(parse).toHaveBeenCalledTimes(5);
  expect(store.read(manifest.id).revision).not.toBe(revision);
  expect(store.read(manifest.id).overrides.greeting).toBe("GLOBAL");
  await put(defaultPath, layerText("changed base"));
  await put(overlayPath, layerText("changed overlay"));
  await put(projectPath, layerText("project", true));
  await store.refresh("a");
  expect(parse).toHaveBeenCalledTimes(8);
  expect(store.read(manifest.id)).toMatchObject({
    values: { greeting: "changed overlay" },
    inherited: { greeting: "changed base" },
  });
  expect(store.setting("skills", "example", "a").enabled).toBe(true);
});

it("keeps missing, deleted, unreadable and invalid files visible and recovers on repair", async () => {
  const directory = await temporary();
  const file = join(directory, "global.yml");
  const defaultPath = join(directory, "default.yml");
  const store = new PluginConfigStore(file, () => manifest, { defaultPath });
  await expect(store.fresh(manifest.id)).rejects.toThrow("ENOENT");
  await put(defaultPath, layerText("base"));
  await expect(store.fresh(manifest.id)).resolves.toMatchObject({
    values: { greeting: "base" },
  });
  await put(file, "profiles: [");
  await expect(store.fresh(manifest.id)).rejects.toThrow(
    "Invalid configuration",
  );
  const parsedInvalid = vi.mocked(parse).mock.calls.length;
  await expect(store.fresh(manifest.id)).rejects.toThrow(
    "Invalid configuration",
  );
  expect(parse).toHaveBeenCalledTimes(parsedInvalid);
  await put(file, "version: 9\n");
  await expect(store.fresh(manifest.id)).rejects.toThrow(
    "Invalid configuration",
  );
  await put(file, layerText("repaired"));
  expect((await store.fresh(manifest.id)).values.greeting).toBe("repaired");
  await rm(file);
  expect((await store.fresh(manifest.id)).values.greeting).toBe("base");
  await mkdir(file);
  await expect(store.fresh(manifest.id)).rejects.toThrow(
    "Invalid configuration",
  );
  await rm(file, { recursive: true });
  await put(file, layerText("recreated"));
  expect((await store.fresh(manifest.id)).values.greeting).toBe("recreated");
  await rm(defaultPath);
  await expect(store.fresh(manifest.id)).rejects.toThrow("ENOENT");
});

it("fills development configuration defaults below explicit composition values", async () => {
  const directory = await temporary();
  const file = join(directory, "global.yml");
  const defaultPath = join(directory, "default.yml");
  const developmentDefaults = join(directory, "development.yml");
  const overlayPath = join(directory, "overlay.yml");
  const timeout = (value: number, enabled = true) =>
    stringify({
      version: 1,
      profiles: {
        default: {
          plugins: { [manifest.id]: { enabled, config: { timeout: value } } },
        },
      },
    });
  await put(defaultPath, layerText("base"));
  await put(developmentDefaults, timeout(40, false));
  const release = new PluginConfigStore(file, () => manifest, { defaultPath });
  const dev = new PluginConfigStore(file, () => manifest, {
    defaultPath,
    developmentDefaults,
    overlayPath,
  });
  await expect(release.fresh(manifest.id)).resolves.toMatchObject({
    values: { timeout: 30, greeting: "base" },
  });
  await expect(dev.fresh(manifest.id)).resolves.toMatchObject({
    values: { timeout: 40, greeting: "base" },
    inherited: { timeout: 40 },
    sources: { timeout: "default" },
  });
  expect(
    dev.layers(null)[0]?.document?.profiles?.default?.plugins?.[manifest.id]
      ?.enabled,
  ).toBeUndefined();
  await put(defaultPath, timeout(45));
  await expect(dev.fresh(manifest.id)).resolves.toMatchObject({
    values: { timeout: 45 },
  });
  await put(file, timeout(50));
  await expect(dev.fresh(manifest.id)).resolves.toMatchObject({
    values: { timeout: 50 },
    inherited: { timeout: 45 },
    sources: { timeout: "global" },
  });
  await put(overlayPath, timeout(60));
  await expect(dev.fresh(manifest.id)).resolves.toMatchObject({
    values: { timeout: 60 },
    sources: { timeout: "overlay" },
  });
});

it("separates project and independent-session paths and releases forgotten scopes", async () => {
  const file = join(await temporary(), "global.yml");
  await put(file, layerText("global"));
  const store = new PluginConfigStore(file, () => manifest);
  for (const [project, session, enabled] of [
    ["a", undefined, false],
    ["b", undefined, true],
    ["independent", "one", false],
    ["independent", "two", true],
  ] as const) {
    await put(
      await store.target(project, session),
      layerText(project, enabled),
    );
    await store.refresh(project, session);
  }
  expect(store.setting("skills", "example", "a").enabled).toBe(false);
  expect(store.setting("skills", "example", "b").enabled).toBe(true);
  expect(store.setting("skills", "example", "independent", "one").enabled).toBe(
    false,
  );
  expect(store.setting("skills", "example", "independent", "two").enabled).toBe(
    true,
  );
  const beforeRetain = vi.mocked(parse).mock.calls.length;
  store.retainScopes(new Set(["global", "b", "session:two"]));
  await store.refresh("b");
  expect(parse).toHaveBeenCalledTimes(beforeRetain);
  await store.refresh("a");
  expect(parse).toHaveBeenCalledTimes(beforeRetain + 1);
  await store.forget({ projectId: "a" });
  await store.refresh("a");
  expect(store.setting("skills", "example", "a").enabled).toBe(true);
  expect(store.read(manifest.id).values.greeting).toBe("global");
});

it("does not merge fresh calls across external edits while another read is in flight", async () => {
  const file = join(await temporary(), "global.yml");
  await put(file, layerText("before"));
  const store = new PluginConfigStore(file, () => manifest);
  await store.initialize();
  const entered = gate();
  const release = gate();
  const originalReadFile = vi.mocked(readFile).getMockImplementation()!;
  vi.mocked(readFile).mockImplementationOnce(async (...args) => {
    const text = await originalReadFile(...args);
    entered.resolve();
    await release.promise;
    return text;
  });
  const first = store.fresh(manifest.id);
  await entered.promise;
  try {
    await put(file, layerText("after"));
    expect((await store.fresh(manifest.id)).values.greeting).toBe("after");
  } finally {
    release.resolve();
  }
  expect((await first).values.greeting).toBe("before");
  expect((await store.fresh(manifest.id)).values.greeting).toBe("after");
});

it("preserves queued edits, comments, and reads while an editor is awaiting its turn", async () => {
  const file = join(await temporary(), "global.yml");
  await put(file, "# keep this comment\n" + layerText("before"));
  const store = new PluginConfigStore(file, () => manifest);
  const entered = gate();
  const release = gate();
  const order: string[] = [];
  const first = editCompositionLayer(file, async (document) => {
    order.push("first");
    entered.resolve();
    await release.promise;
    document.setIn(
      ["profiles", "default", "plugins", manifest.id, "config", "timeout"],
      41,
    );
  });
  await entered.promise;
  const second = editCompositionLayer(file, (document) => {
    order.push("second");
    document.setIn(
      ["profiles", "default", "plugins", manifest.id, "config", "greeting"],
      "after",
    );
  });
  try {
    expect((await store.fresh(manifest.id)).values.greeting).toBe("before");
    expect(order).toEqual(["first"]);
  } finally {
    release.resolve();
  }
  await Promise.all([first, second]);
  expect(order).toEqual(["first", "second"]);
  expect((await store.fresh(manifest.id)).values).toEqual({
    greeting: "after",
    timeout: 41,
  });
  expect(await readNativeFile(file, "utf8")).toContain("# keep this comment");
});
