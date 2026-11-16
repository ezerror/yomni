import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginFrontendApi, PluginSlotRequest } from "@yomni/contracts";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  published: new Map<string, unknown>(),
}));
vi.mock("electron", () => ({
  ipcRenderer: {
    invoke: bridge.invoke,
    on: bridge.on,
    removeListener: vi.fn(),
    send: vi.fn(),
  },
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) =>
      bridge.published.set(name, api),
  },
}));
import { createPluginUiHostApi } from "../src/preload/plugin-ui-api";

beforeEach(() => {
  bridge.invoke.mockReset();
  bridge.on.mockClear();
  bridge.published.clear();
});
afterEach(() => vi.unstubAllGlobals());

const request: PluginSlotRequest = { operation: "snapshot", mount: "mount" };
const businessValues = [
  {
    ok: false,
    error: {
      code: "BUSINESS",
      source: "owner",
      message: "Data",
      retryable: false,
    },
  },
  { status: "cancelled" },
];
const cancelled = {
  ok: false,
  error: {
    code: "CANCELLED",
    source: "plugin-service",
    message: "Slot disposed",
    retryable: false,
  },
};

it.each(businessValues)(
  "unwraps only transport layers and preserves the business value %j",
  async (value) => {
    const api = createPluginUiHostApi();
    bridge.invoke.mockResolvedValue({ ok: true, value });
    expect(await api.slotCall({ slot: "slot", locale: "en", request })).toEqual(
      value,
    );
    expect(await api.workspaceSlotCall({ locale: "en", request })).toEqual(
      value,
    );

    bridge.invoke.mockResolvedValue({
      ok: true,
      value: { status: "ok", value },
    });
    expect(await api.toolSlotCall("token", request)).toEqual(value);

    bridge.invoke.mockResolvedValue({
      status: "ok",
      value: { ok: true, value },
    });
    expect(await api.hostPanelCall("token", "slots", request)).toEqual(value);
    expect(await api.hostPanelCall("token", "services.call", {})).toEqual(
      value,
    );

    bridge.invoke.mockResolvedValue({ status: "ok", value });
    expect(await api.hostPanelCall("token", "snapshot")).toEqual(value);
  },
);

it("preserves tool-open tokens and UI-request views", async () => {
  const api = createPluginUiHostApi();
  bridge.invoke.mockResolvedValue({ ok: true, value: { token: "token" } });
  expect(
    await api.toolSlotOpen({
      sessionId: "session",
      callId: "call",
      phase: "result",
      locale: "en",
    }),
  ).toEqual({ token: "token" });
  const view = { title: "Page", children: [], data: businessValues[0] };
  bridge.invoke.mockResolvedValue({ ok: true, value: view });
  expect(
    await api.uiRequest({ id: "view", sessionId: "", locale: "en" }),
  ).toEqual(view);
});

it("restores typed cancellation for slot and UI adapters while retaining tool cancellation semantics", async () => {
  const api = createPluginUiHostApi();
  bridge.invoke.mockResolvedValue(cancelled);
  for (const call of [
    () => api.slotCall({ slot: "slot", locale: "en", request }),
    () => api.workspaceSlotCall({ locale: "en", request }),
    () =>
      api.toolSlotOpen({
        sessionId: "session",
        callId: "call",
        phase: "result",
        locale: "en",
      }),
    () => api.toolSlotCall("token", request),
    () => api.uiRequest({ id: "view", sessionId: "", locale: "en" }),
  ]) {
    await expect(call()).rejects.toMatchObject({
      name: "RemoteHostError",
      code: "CANCELLED",
      source: "plugin-service",
    });
  }
  bridge.invoke.mockResolvedValue({ status: "ok", value: cancelled });
  await expect(
    api.hostPanelCall("token", "slots", request),
  ).rejects.toMatchObject({ name: "RemoteHostError", code: "CANCELLED" });
  bridge.invoke.mockResolvedValue({ ok: true, value: { status: "cancelled" } });
  await expect(api.toolSlotCall("token", request)).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("the real guest preload unwraps slot replies once and retains its binding epoch", async () => {
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  await import("../src/preload/plugin-frontend");
  vi.stubGlobal("yomniPlugin", bridge.published.get("yomniPlugin"));
  const { yomni: api } = await import(
    "../../../packages/plugin-sdk/src/frontend-yomni"
  );
  const changed = bridge.on.mock.calls.find(
    ([event]) => event === "yomni.frontend.workspace-changed",
  )![1] as Function;
  changed(
    {},
    { epoch: 7, active: true, projectId: "project", sessionId: "session" },
  );
  for (const value of businessValues) {
    bridge.invoke.mockResolvedValue({ ok: true, value });
    expect(await api.slots.call(request)).toEqual(value);
  }
  expect(bridge.invoke).toHaveBeenLastCalledWith("yomni.frontend.slots", {
    request,
    epoch: 7,
  });
  bridge.invoke.mockResolvedValue(cancelled);
  await expect(api.slots.call(request)).rejects.toMatchObject({
    name: "RemoteHostError",
    code: "CANCELLED",
  });
});
