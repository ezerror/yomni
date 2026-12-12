import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  GLOBAL_SHORTCUT_PERMISSION,
  GLOBAL_SHORTCUTS_CONTRACT,
  GlobalShortcutsClient,
} from "@yomni/plugin-sdk/global-shortcuts";
import { globalShortcutsSource } from "../src/main/platform/global-shortcuts-source";

it("delivers only the registered accelerator and releases registrations when the owning plugin is disabled", async () => {
  const active = new Map<string, () => void>();
  const native = {
    isRegistered: (key: string) => active.has(key),
    register: (key: string, press: () => void) => {
      if (key === "Alt+F4" || active.has(key)) return false;
      active.set(key, press);
      return true;
    },
    unregister: (key: string) => {
      active.delete(key);
    },
  };
  const source = globalShortcutsSource(native);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => ".",
  );
  runtime.add(source);
  const clients = new Map<string, GlobalShortcutsClient>();
  for (const name of ["first", "second", "unprivileged"]) {
    const id = "test." + name;
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name,
        version: "1",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions:
          name === "unprivileged" ? [] : [GLOBAL_SHORTCUT_PERMISSION],
        consumes: {
          shortcut: { ...GLOBAL_SHORTCUTS_CONTRACT, autoBind: true },
        },
      }),
      load: async () => ({
        activate: async (host: PluginContext) => {
          clients.set(
            name,
            new GlobalShortcutsClient(host.services!.shortcut!),
          );
          return {};
        },
      }),
    });
  }
  const enabled = new Set([
    source.manifest.id,
    "test.first",
    "test.second",
    "test.unprivileged",
  ]);
  try {
    await runtime.reconcile(enabled);
    expect(
      runtime
        .list()
        .filter((entry) => entry.error)
        .map((entry) => [entry.manifest.id, entry.error]),
    ).toEqual([
      [
        "test.unprivileged",
        expect.stringContaining("Undeclared service permission"),
      ],
    ]);
    expect(clients.has("unprivileged")).toBe(false);
    const first = clients.get("first")!,
      second = clients.get("second")!;
    const onPressed = vi.fn();
    const lease = await first.register({
      accelerator: "Ctrl+Shift+8",
      onPressed,
    });
    const press = active.get("Ctrl+Shift+8")!;
    await expect(
      second.register({ accelerator: "Ctrl+Shift+8", onPressed }),
    ).rejects.toThrow();
    await expect(
      second.register({ accelerator: "Alt+F4", onPressed }),
    ).rejects.toThrow();
    press();
    expect(onPressed).toHaveBeenCalledWith(lease.signal);
    enabled.delete("test.first");
    await runtime.reconcile(enabled);
    expect(lease.signal.aborted).toBe(true);
    expect(active.size).toBe(0);
    const replacement = await second.register({
      accelerator: "Ctrl+Shift+8",
      onPressed,
    });
    lease.release();
    press();
    expect(onPressed).toHaveBeenCalledTimes(1);
    expect(active.size).toBe(1);
    replacement.release();
    expect(active.size).toBe(0);
  } finally {
    await runtime.close();
  }
});
