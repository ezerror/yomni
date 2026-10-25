import { expect, it, vi } from "vitest";
import { PluginRuntime, type PluginSource } from "@anypal/plugin-host";

it("rejects an arbitrary legacy plugin before loading code or starting dependencies, including retries", async () => {
  const activate = vi.fn();
  const load = vi.fn(async () => ({ activate }));
  const dependencyLoad = vi.fn(async () => ({ activate: vi.fn() }));
  const storage = vi.fn(async () => "unused");
  const runtime = new PluginRuntime([], () => true, storage);
  const manifest: PluginSource["manifest"] = {
    apiVersion: 1,
    id: "example.unmigrated",
    name: "Unmigrated",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    extensions: ["pal.ui.panel"],
    contributions: ["commands"],
    dependencies: [{ id: "example.dependency", version: "1.0.0" }],
  };
  runtime.add({ manifest, load });
  runtime.add({
    manifest: {
      ...manifest,
      id: "example.dependency",
      declarations: {},
      dependencies: [],
    },
    load: dependencyLoad,
  });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await runtime.reconcile(new Set([manifest.id]));
      expect(
        runtime.list().find((entry) => entry.manifest.id === manifest.id),
      ).toMatchObject({
        state: "error",
        error: expect.stringContaining("Plugin declarations required"),
      });
      expect(runtime.available(manifest.id, "project")).toBe(false);
      expect(runtime.ui.list("project")).toEqual([]);
      expect(runtime.commands.list("project")).toEqual([]);
    }
    expect(load).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    expect(dependencyLoad).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});
