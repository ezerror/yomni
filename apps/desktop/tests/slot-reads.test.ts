import { expect, it, vi } from "vitest";
import { createSlotCaller } from "../src/preload/slot-reads";

it("batches nested pulls, releases replies independently and flushes before close", async () => {
  const send = vi.fn();
  const invoke = vi.fn(async () => ({ ok: true, value: null }));
  const on = vi.fn();
  const call = createSlotCaller({ send, invoke, on } as never);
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
