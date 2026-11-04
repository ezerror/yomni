import { expect, it, vi } from "vitest";
import type {
  FrontendServiceChannel,
  FrontendServiceTransport,
} from "@anypal/contracts/frontend-services";
import { createFrontendServiceHandle } from "../../../packages/plugin-sdk/src/frontend-services";

function delayedTransport() {
  let resolve!: (channel: FrontendServiceChannel) => void;
  const opening = new Promise<FrontendServiceChannel>((accept) => {
    resolve = accept;
  });
  const transport: FrontendServiceTransport = {
    call: async <T>() => "snapshot" as T,
    open: vi.fn(() => opening),
    next: vi.fn(async () => ({ done: false as const, value: "late" })),
    close: vi.fn(async () => {}),
  };
  return { transport, resolve };
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

it.each(["return", "throw"] as const)(
  "finishes local %s before delayed registration and closes its late channel once",
  async (operation) => {
    const host = delayedTransport();
    const handle = createFrontendServiceHandle(host.transport, "data");
    const events = handle.subscribe("changed");
    const reason = new Error("consumer stopped");
    let finished = false;
    const closing = (
      operation === "return" ? events.return!() : events.throw!(reason)
    ).then(
      (result) => {
        expect(operation).toBe("return");
        expect(result).toEqual({ done: true, value: undefined });
        finished = true;
      },
      (error) => {
        expect(operation).toBe("throw");
        expect(error).toBe(reason);
        finished = true;
      },
    );
    try {
      await nextTurn();
      expect(finished).toBe(true);
      expect(host.transport.close).not.toHaveBeenCalled();
    } finally {
      host.resolve({ id: "late-channel" });
      await closing;
      await nextTurn();
    }
    expect(host.transport.close).toHaveBeenCalledExactlyOnceWith(
      "late-channel",
    );
    expect(host.transport.next).not.toHaveBeenCalled();
    await events.return!();
    expect(host.transport.close).toHaveBeenCalledTimes(1);
  },
);

it("ends a pending pull and releases the snapshot barrier when a subscription is returned", async () => {
  const host = delayedTransport();
  const handle = createFrontendServiceHandle(host.transport, "data");
  const events = handle.subscribe("changed");
  let pulled = false;
  const next = events.next().then((result) => {
    expect(result).toEqual({ done: true, value: undefined });
    pulled = true;
  });
  let snapshotted = false;
  const snapshot = handle.call("snapshot", {}).then((value) => {
    expect(value).toBe("snapshot");
    snapshotted = true;
  });
  const closing = events.return!();
  try {
    await nextTurn();
    expect(pulled).toBe(true);
    expect(snapshotted).toBe(true);
  } finally {
    host.resolve({ id: "late-channel" });
    await Promise.all([next, closing, snapshot]);
    await nextTurn();
  }
  expect(host.transport.close).toHaveBeenCalledExactlyOnceWith("late-channel");
  expect(host.transport.next).not.toHaveBeenCalled();
});

it("aborts only the local call while retaining disposal of its late channel", async () => {
  const host = delayedTransport();
  const handle = createFrontendServiceHandle(host.transport, "data");
  const controller = new AbortController();
  const reason = new Error("cancelled locally");
  const call = handle.call("read", {}, { signal: controller.signal });
  const rejected = expect(call).rejects.toBe(reason);
  await nextTurn();
  expect(host.transport.open).toHaveBeenCalledOnce();
  controller.abort(reason);
  await rejected;
  expect(host.transport.close).not.toHaveBeenCalled();
  await expect(handle.call("snapshot", {})).resolves.toBe("snapshot");
  host.resolve({ id: "late-channel" });
  await nextTurn();
  expect(host.transport.close).toHaveBeenCalledExactlyOnceWith("late-channel");
  expect(host.transport.next).not.toHaveBeenCalled();
});
