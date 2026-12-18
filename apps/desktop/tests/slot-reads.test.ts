import { expect, it, vi } from "vitest";
import { createPluginCallers } from "../src/preload/slot-reads";

it("batches nested pulls, releases replies independently and flushes before close", async () => {
  const send = vi.fn();
  const invoke = vi.fn(async () => ({ ok: true, value: null }));
  const on = vi.fn();
  const { slotCall: call } = createPluginCallers({ send, invoke, on } as never);
  const read = (operation: string, id: string) =>
    call({
      request: {
        operation: "nested",
        request: {
          operation: "service",
          request: { operation, id },
        },
      },
    } as never);
  const first = read("next", "one");
  await Promise.resolve();
  const second = read("next", "two");
  await read("close", "one");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.invocationCallOrder[0]).toBeLessThan(
    invoke.mock.invocationCallOrder[0]!,
  );
  const [a, b] = send.mock.calls[0]![1];
  const reply = on.mock.calls[0]![1];
  reply({}, b.id, { ok: true, value: 42 });
  expect(await second).toBe(42);
  reply({}, a.id, {
    ok: false,
    error: {
      code: "CANCELLED",
      source: "plugin-service",
      message: "cancelled",
      retryable: false,
    },
  });
  await expect(first).rejects.toMatchObject({ code: "CANCELLED" });
});

it("dispatches sibling mounts together without coupling their replies or reordering disposal", async () => {
  const send = vi.fn(), on = vi.fn();
  const invoke = vi.fn(async () => ({ ok: true, value: null }));
  const { slotCall: call } = createPluginCallers({ send, on, invoke } as never);
  const mount = (slot: string) => call({
    request: { operation: "nested", request: { operation: "mount", slot, context: {} } },
  } as never);
  const a = mount("a"), b = mount("b");
  await call({ request: { operation: "dispose", mount: "parent" } } as never);
  expect(send.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[0]!);
  const [first, second] = send.mock.calls[0]![1];
  const reply = on.mock.calls.find(([channel]) => channel === "plugins:slot-read-results")![1];
  reply({}, [
    { id: second.id, result: { ok: true, value: { id: "child-b" } } },
    { id: first.id, result: { ok: true, value: { id: "child-a" } } },
  ]);
  expect(await b).toEqual({ id: "child-b" });
  expect(await a).toEqual({ id: "child-a" });
});

it("batches views by mount and sends them before actions and unmounts", async () => {
  const send = vi.fn(), on = vi.fn();
  const invoke = vi.fn(async () => ({ ok: true, value: { children: [] } }));
  const { uiRequest, uiUnmount } = createPluginCallers({ send, invoke, on } as never);
  const view = { id: "test", sessionId: "s", locale: "en", mountId: "first" };
  const a = uiRequest(view);
  const b = uiRequest({ ...view, mountId: "second" });
  await uiUnmount(view);
  expect(send.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[0]!);
  const [, requests] = send.mock.calls[0]!;
  expect(requests.map((r: { channel: string }) => r.channel)).toEqual([
    "plugins:ui-request", "plugins:ui-request",
  ]);
  const reply = on.mock.calls.find(([name]) => name === "plugins:slot-read-results")![1];
  reply({}, requests.map(({ id }: { id: string }) => ({ id, result: { ok: true, value: { children: [] } } })));
  await Promise.all([a, b]);
  const action = { ...view, action: { id: "run" } };
  await uiRequest(action);
  expect(invoke).toHaveBeenLastCalledWith("plugins:ui-request", action);
});
