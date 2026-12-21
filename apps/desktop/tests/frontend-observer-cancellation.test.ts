import { afterEach, expect, it, vi } from "vitest";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import type { FrontendServiceTransport } from "@yomni/contracts/frontend-services";
import { RemoteHostError } from "@yomni/contracts";
import { createFrontendServiceHandle } from "../../../packages/plugin-sdk/src/frontend-services";
import {
  observePluginChanges,
  observePublicInteractions,
  observeRunEvents,
  observeServiceEvents,
} from "../../../packages/plugin-sdk/src/application-clients";
import { conversationWorkflowClient } from "../../../packages/plugin-sdk/src/conversation-workflow";
import { applicationUpdatesClient } from "../../../packages/plugin-sdk/src/updates";

afterEach(() => vi.restoreAllMocks());
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
const observers = ["service", "conversation", "updates"] as const;
function observe(
  kind: (typeof observers)[number],
  handle: ServiceHandle,
  listener: (value: unknown) => void,
) {
  if (kind === "service")
    return observeServiceEvents(
      (signal) => handle.subscribe("changed", { signal }),
      listener,
    );
  if (kind === "conversation")
    return conversationWorkflowClient({ query: handle }).onChanged(listener);
  return applicationUpdatesClient({
    query: handle,
    operations: handle,
  }).onChanged(listener);
}
function remote(next: FrontendServiceTransport["next"]) {
  const close = vi.fn(async () => {});
  const handle = createFrontendServiceHandle(
    {
      call: async <T>() => undefined as T,
      open: async () => ({ id: "channel" }),
      next,
      close,
    },
    "data",
  );
  return { handle, close };
}

it.each(observers)(
  "%s observer treats remote cancellation as completion and reports genuine provider failures",
  async (kind) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reasons = [
      new RemoteHostError(
        "CANCELLED",
        "plugin-service",
        "Owner stopped",
        false,
      ),
      new DOMException("View unmounted", "AbortError"),
      new RemoteHostError(
        "UNAVAILABLE",
        "plugin-service",
        "Provider failed",
        true,
      ),
      new Error("Provider failed"),
    ];
    for (const [index, reason] of reasons.entries()) {
      warn.mockClear();
      const f = remote(async () => {
        throw reason;
      });
      const listener = vi.fn();
      const stop = observe(kind, f.handle, listener);
      await nextTurn();
      expect(listener).not.toHaveBeenCalled();
      if (index < 2) expect(warn).not.toHaveBeenCalled();
      else expect(warn).toHaveBeenCalledWith(expect.any(String), reason);
      expect(f.close).toHaveBeenCalledExactlyOnceWith("channel");
      stop();
    }
  },
);

it.each(observers)(
  "%s observer preserves listener exceptions even when they look like cancellation",
  async (kind) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reason = new DOMException("Listener failed", "AbortError");
    let pulls = 0;
    const f = remote(async () =>
      pulls++ ? { done: true } : { done: false, value: { revision: 1 } },
    );
    const stop = observe(kind, f.handle, () => {
      throw reason;
    });
    await nextTurn();
    expect(warn).toHaveBeenCalledWith(expect.any(String), reason);
    expect(f.close).toHaveBeenCalledExactlyOnceWith("channel");
    stop();
  },
);

it.each(observers)(
  "%s observer stops a pending remote pull without a false failure warning",
  async (kind) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let entered!: () => void;
    const pulling = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const f = remote(() => {
      entered();
      return new Promise(() => {});
    });
    const stop = observe(kind, f.handle, vi.fn());
    await pulling;
    stop();
    await nextTurn();
    expect(warn).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledExactlyOnceWith("channel");
  },
);

it.each([
  ["catalog", observePluginChanges],
  ["interaction", observePublicInteractions],
  ["run", observeRunEvents],
] as const)("shares %s events within one transport and releases only the last listener", async (_, observe) => {
  let emit!: (event: { done: false; value: unknown }) => void;
  const open = vi.fn(async () => ({ id: "stream" }));
  const close = vi.fn(async () => {});
  const services = {
    open,
    close,
    next: () =>
      new Promise((resolve) => {
        emit = resolve;
      }),
  };
  const listener = vi.fn();
  const first = observe(listener, { services } as never);
  const second = observe(listener, { services } as never);
  await nextTurn();
  expect(open).toHaveBeenCalledTimes(1);
  first();
  first();
  expect(close).not.toHaveBeenCalled();
  emit({ done: false, value: { kind: "content" } });
  await nextTurn();
  expect(listener).toHaveBeenCalledTimes(1);
  const third = observe(listener, {
    services: { ...services },
  } as never);
  second();
  await nextTurn();
  expect(open).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(1);
  third();
  await nextTurn();
  expect(close).toHaveBeenCalledTimes(2);
});

it("keeps presentation and catalog notifications separate on one contribution", async () => {
  const open = vi.fn(async (service: unknown) => ({ id: String(service) }));
  const close = vi.fn(async () => {});
  const services = { open, close, next: () => new Promise(() => {}) };
  const stopCatalog = observePluginChanges(vi.fn(), { services } as never);
  const stopInteraction = observePublicInteractions(vi.fn(), { services } as never);
  await nextTurn();
  expect(open).toHaveBeenCalledTimes(2);
  stopInteraction();
  await nextTurn();
  expect(close).toHaveBeenCalledTimes(1);
  stopCatalog();
  await nextTurn();
  expect(close).toHaveBeenCalledTimes(2);
});
