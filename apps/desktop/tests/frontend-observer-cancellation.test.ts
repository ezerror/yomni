import { afterEach, expect, it, vi } from "vitest";
import type { ServiceHandle } from "@anypal/contracts/plugin";
import type { FrontendServiceTransport } from "@anypal/contracts/frontend-services";
import { RemoteHostError } from "@anypal/contracts";
import { createFrontendServiceHandle } from "../../../packages/plugin-sdk/src/frontend-services";
import { observeServiceEvents } from "../../../packages/plugin-sdk/src/application-clients";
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
