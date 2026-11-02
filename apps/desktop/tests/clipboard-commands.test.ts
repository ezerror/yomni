import { expect, it, vi } from "vitest";
import { HOST_CAPABILITIES } from "@anypal/contracts";
import type { PluginRuntime } from "@anypal/plugin-host";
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
        commands: [{ id: "pal.clipboard.write", reason: "Copy selected text" }],
      },
    },
  });
  expect(manifest.permissions).toContain("pal.clipboard.write");
  expect(HOST_CAPABILITIES["pal.permission.clipboard.write"]).toBe(1);
});
it("dispatches authorized copies and rejects revoked, aborted, undeclared and invalid calls", async () => {
  let granted = true;
  const write = vi.fn();
  const permissions = { define: vi.fn() };
  const commands = new CommandRegistry(
    () => true,
    () => (granted ? ["pal.clipboard.write"] : []),
  );
  registerClipboardCommands(
    { commands, permissions } as unknown as PluginRuntime,
    write,
  );
  expect(permissions.define).toHaveBeenCalledWith("pal.clipboard", [
    expect.objectContaining({ id: "pal.clipboard.write", scope: "global" }),
  ]);
  const controller = new AbortController();
  const context = { sessionId: "s", runId: "r", signal: controller.signal };
  const request = { id: "example.clip.panel", sessionId: "s", locale: "en" };
  const run = (input: unknown, allowed = ["pal.clipboard.write"]) =>
    commands.executeBound(
      "example.clip",
      "pal.clipboard.write",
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
