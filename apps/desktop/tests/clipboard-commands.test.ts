import { expect, it, vi } from "vitest";
import { HOST_CAPABILITIES } from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { registerClipboardCommands } from "../src/main/plugins/clipboard/clipboard-command-service";

it("registers write-only clipboard permission and derives installation permissions from consumption", () => {
  const manifest = parsePluginManifest({
    apiVersion: 1,
    id: "example.clip",
    name: "Copy",
    version: "1.0.0",
    main: "index.js",
    declarations: {
      consumes: {
        commands: [{ id: "yomni.clipboard.write", reason: "Copy selected text" }],
      },
    },
  });
  expect(manifest.permissions).toContain("yomni.clipboard.write");
  expect(HOST_CAPABILITIES["yomni.permission.clipboard.write"]).toBe(1);
});
it("dispatches authorized copies and rejects revoked, aborted, undeclared and invalid calls", async () => {
  let granted = true;
  const write = vi.fn();
  const permissions = { define: vi.fn() };
  const commands = new CommandRegistry(
    () => true,
    () => (granted ? ["yomni.clipboard.write"] : []),
  );
  registerClipboardCommands(
    { commands, permissions } as unknown as PluginRuntime,
    write,
  );
  expect(permissions.define).toHaveBeenCalledWith("yomni.clipboard", [
    expect.objectContaining({ id: "yomni.clipboard.write", scope: "global" }),
  ]);
  const controller = new AbortController();
  const context = { sessionId: "s", runId: "r", signal: controller.signal };
  const request = { id: "example.clip.panel", sessionId: "s", locale: "en" };
  const run = (input: unknown, allowed = ["yomni.clipboard.write"]) =>
    commands.executeBound(
      "example.clip",
      "yomni.clipboard.write",
      input,
      context,
      request,
      allowed,
    );
  await run({ text: "git apply <<'PATCH'\nexact patch\nPATCH" });
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "git apply <<'PATCH'\nexact patch\nPATCH",
  );
  await expect(run({ text: "bad" }, [])).rejects.toThrow();
  await expect(run({ text: 123 })).rejects.toThrow();
  const largeText = "x".repeat(3 * 1024 * 1024);
  await run({ text: largeText });
  expect(write).toHaveBeenLastCalledWith(largeText);
  granted = false;
  await expect(run({ text: "revoked" })).rejects.toThrow();
  granted = true;
  controller.abort();
  await expect(run({ text: "late" })).rejects.toThrow();
  expect(write).toHaveBeenCalledTimes(2);
});
it("keeps a clipboard command pending until the asynchronous system write completes", async () => {
  let finishWrite!: () => void;
  const write = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const commands = new CommandRegistry(
    () => true,
    () => ["yomni.clipboard.write"],
  );
  const copy = vi.fn(() => write);
  registerClipboardCommands(
    { commands, permissions: { define: vi.fn() } } as unknown as PluginRuntime,
    copy,
  );
  const run = () =>
    commands.executeBound(
      "example.clip",
      "yomni.clipboard.write",
      { text: "exact text" },
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
      { id: "example.clip.panel", sessionId: "s", locale: "en" },
      ["yomni.clipboard.write"],
    );
  const completion = run();
  let settled = false;
  void completion.then(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(copy).toHaveBeenCalledWith("exact text"));
  expect(settled).toBe(false);
  finishWrite();
  await expect(completion).resolves.toBeNull();
  copy.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await expect(run()).rejects.toThrow("Clipboard unavailable");
});
