import { afterEach, expect, it, vi } from "vitest";
vi.mock("@yomni/contracts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ...(await import("../../../packages/contracts/src/host-result")),
}));
import {
  RemoteHostError,
  encodeHostBridgeError,
  reviveHostBridgeError,
} from "@yomni/contracts";
import { encodeBridgeApi } from "../src/preload/bridge-errors";
import { bridgeErrorApi } from "../../../packages/plugin-sdk/src/bridge-errors";
import { applicationPlatform } from "../../../packages/plugin-sdk/src/application";
import { yomni } from "../../../packages/plugin-sdk/src/frontend-yomni";

afterEach(() => vi.unstubAllGlobals());

it("only reconstructs a marked failure, preserving provider fields and abort semantics", () => {
  const conflict = new RemoteHostError(
    "CONFLICT",
    "fixture",
    "Changed elsewhere",
    true,
  );
  expect(reviveHostBridgeError(encodeHostBridgeError(conflict))).toMatchObject({
    name: "RemoteHostError",
    code: "CONFLICT",
    source: "fixture",
    retryable: true,
  });
  const abort = reviveHostBridgeError(
    encodeHostBridgeError(new DOMException("Disposed", "AbortError")),
  );
  expect(abort).toBeInstanceOf(Error);
  expect(abort).toMatchObject({
    name: "AbortError",
    code: "CANCELLED",
    message: "Disposed",
  });
  const plain = {
    code: "CANCELLED",
    source: "business",
    message: "A value",
    retryable: false,
  };
  expect(reviveHostBridgeError(plain)).toBe(plain);
});

it("returns successful business objects, HostResult values, arrays and bytes by their original identity", async () => {
  const values = [
    {
      ok: false,
      error: {
        code: "CANCELLED",
        source: "business",
        message: "value",
        retryable: false,
      },
    },
    {
      __yomniHostBridgeError: "v1",
      name: "RemoteHostError",
      error: {
        code: "CANCELLED",
        source: "business",
        message: "value",
        retryable: false,
      },
    },
    [1, { nested: true }],
    new Uint8Array([0, 128, 255]),
  ];
  for (const value of values) {
    const api = bridgeErrorApi(encodeBridgeApi({ read: async () => value }));
    expect(await api.read()).toBe(value);
  }
});

it("does not turn unknown errors or synchronous callback exceptions into cancellation", async () => {
  const failure = new Error("Actual provider failure");
  const listenerFailure = new DOMException("Listener failure", "AbortError");
  const api = bridgeErrorApi(
    encodeBridgeApi({
      read: async () => {
        throw failure;
      },
      emit: (callback: () => void) => callback(),
    }),
  );
  await expect(api.read()).rejects.toBe(failure);
  expect(() =>
    api.emit(() => {
      throw listenerFailure;
    }),
  ).toThrow(listenerFailure);
});

it("preserves frozen API enumeration/spreads and stable methods without proxying the frozen target", async () => {
  const raw = Object.freeze({
    ui: Object.freeze({ slotCall: async () => "ok" }),
  });
  const api = bridgeErrorApi(raw);
  expect(api).toBe(bridgeErrorApi(raw));
  expect(api.ui).toBe(api.ui);
  expect(api.ui.slotCall).toBe(api.ui.slotCall);
  expect("ui" in api).toBe(true);
  expect(Object.keys(api)).toEqual(["ui"]);
  expect(await { ...api.ui }.slotCall()).toBe("ok");
  expect({ ...api }.ui).toBe(api.ui);
});

it("adapts returned API methods and unsubscribe functions, without making callback registration asynchronous", async () => {
  let callback: (() => void) | undefined;
  const off = vi.fn(() => {
    callback = undefined;
  });
  const failure = new RemoteHostError(
    "CANCELLED",
    "fixture",
    "Owner stopped",
    false,
  );
  const mount = {
    snapshot: async () => {
      throw failure;
    },
  };
  const api = bridgeErrorApi(
    encodeBridgeApi({
      onChanged(listener: () => void) {
        callback = listener;
        return off;
      },
      emit() {
        callback?.();
      },
      mount: async () => mount,
    }),
  );
  const listener = vi.fn();
  const first = api.onChanged(listener);
  expect(typeof first).toBe("function");
  expect(first).toBe(api.onChanged(listener));
  api.emit();
  expect(listener).toHaveBeenCalledOnce();
  first();
  api.emit();
  expect(listener).toHaveBeenCalledOnce();
  const opened = await api.mount();
  expect(opened).toBe(await api.mount());
  await expect(opened.snapshot()).rejects.toMatchObject({
    code: "CANCELLED",
    name: "RemoteHostError",
  });
});

it("uses the same facade in the application and standalone public SDK entry points", async () => {
  const raw = Object.freeze({
    command: {
      execute: async () => {
        throw encodeHostBridgeError(
          new RemoteHostError(
            "CONFLICT",
            "fixture",
            "Changed elsewhere",
            false,
          ),
        );
      },
    },
  });
  vi.stubGlobal("yomniPlatform", raw);
  vi.stubGlobal("yomniPlugin", raw);
  expect(applicationPlatform()).toBe(applicationPlatform());
  await expect(yomni.command.execute("fixture", {})).rejects.toMatchObject({
    code: "CONFLICT",
    name: "RemoteHostError",
  });
});

it("keeps standalone top-level methods bound to their captured raw API", () => {
  const api = {
    calls: 0,
    ready() {
      this.calls++;
      return this === api;
    },
  };
  vi.stubGlobal("yomniPlugin", api);
  const ready = yomni.ready;
  expect(ready()).toBe(true);
  expect(yomni.ready).toBe(ready);
  expect(api.calls).toBe(1);
});
