import type { PluginContext, ToolContext } from "@yomni/contracts";
import {
  GLOBAL_SHORTCUT_PERMISSION,
  type GlobalShortcutRegistration,
} from "@yomni/plugin-sdk/global-shortcuts";
import { describe, expect, it, vi } from "vitest";
import { snapshotShortcut } from "../src/snapshot-shortcut";

const session = (sessionId: string): ToolContext => ({
  sessionId,
  projectId: "project",
  runId: "",
  signal: new AbortController().signal,
});
const target = { pid: 4, window_id: 71, title: "Fixture" };
const input = { ...target, includeText: true, enabled: true };
function fixture() {
  const lifetime = new AbortController();
  const host: Partial<PluginContext> = {
    signal: lifetime.signal,
    grantedPermissions: new Set([GLOBAL_SHORTCUT_PERMISSION]),
    invalidateUi: vi.fn(),
  };
  const registrations: {
    input: GlobalShortcutRegistration;
    controller: AbortController;
    release: ReturnType<typeof vi.fn>;
  }[] = [];
  const register = vi.fn(
    async (_method: string, input: GlobalShortcutRegistration) => {
      const controller = new AbortController();
      const release = vi.fn(() => controller.abort());
      registrations.push({ input, controller, release });
      return { signal: controller.signal, release };
    },
  );
  const list = vi.fn(async () => [target]);
  const capture = vi.fn(async () => ({ status: "staged" }));
  const api = snapshotShortcut(
    {
      ...host,
      services: { globalShortcuts: { call: register } },
    } as unknown as PluginContext,
    { list, capture },
  );
  return { api, registrations, register, capture, lifetime };
}

describe("conversation window shortcuts", () => {
  it("captures into the bound conversation and discards a released callback when moving the binding", async () => {
    const f = fixture();
    await f.api.configure(input, session("first"));
    const first = f.registrations[0]!;
    await first.input.onPressed(first.controller.signal);
    expect(f.capture).toHaveBeenCalledWith(
      { pid: 4, window_id: 71, includeText: true },
      expect.objectContaining({ projectId: "project", sessionId: "first" }),
    );
    expect(f.api.state(session("second"))).toMatchObject({ other: true });
    await f.api.configure({ enabled: false }, session("second"));
    expect(first.release).not.toHaveBeenCalled();
    await f.api.configure(input, session("second"));
    expect(first.controller.signal.aborted).toBe(true);
    await first.input.onPressed(new AbortController().signal);
    expect(f.capture).toHaveBeenCalledTimes(1);
    f.api.forget("project", "second");
    expect(f.registrations[1]!.controller.signal.aborted).toBe(true);
  });
  it("clears revoked and failed registrations and releases on host shutdown", async () => {
    const f = fixture();
    f.register.mockRejectedValueOnce(new Error("shortcut busy"));
    await expect(f.api.configure(input, session("s"))).rejects.toThrow(
      "shortcut busy",
    );
    expect(f.api.state(session("s")).target).toBeUndefined();
    await f.api.configure(input, session("s"));
    f.registrations[0]!.controller.abort();
    expect(f.api.state(session("s")).target).toBeUndefined();
    await f.api.configure(input, session("s"));
    f.lifetime.abort();
    expect(f.registrations[1]!.controller.signal.aborted).toBe(true);
  });
});
