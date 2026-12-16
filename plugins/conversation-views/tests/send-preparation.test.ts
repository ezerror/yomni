import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SEND_PREPARATION_MS,
  SendPreparation,
  UnsentMessage,
} from "../ui/features/chat/send-preparation";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it.each(["timeout", "stopped"] as const)(
  "does not forward after %s even if the pending read eventually returns",
  async (reason) => {
    const read = Promise.withResolvers<string>();
    const start = vi.fn();
    const pending = new SendPreparation();
    const send = (async () => {
      const result = await pending.wait(read.promise);
      pending.forward();
      start(result);
    })();
    const failure = expect(send).rejects.toMatchObject({ reason });
    if (reason === "timeout") {
      await vi.advanceTimersByTimeAsync(SEND_PREPARATION_MS - 1);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
    } else {
      expect(pending.stop()).toBe(true);
    }
    await failure;
    expect(pending.stop()).toBe(false);
    read.resolve("old");
    await vi.runAllTimersAsync();
    expect(start).not.toHaveBeenCalled();
    expect(() => pending.forward()).toThrow(UnsentMessage);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("checks cancellation between the last completed read and forwarding", async () => {
  const send = new SendPreparation();
  expect(await send.wait(Promise.resolve("ready"))).toBe("ready");
  expect(send.stop()).toBe(true);
  expect(() => send.forward()).toThrow(UnsentMessage);
});

it("does not treat an already submitted request as unsent", async () => {
  const send = new SendPreparation();
  send.forward();
  expect(send.stop()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(SEND_PREPARATION_MS * 2);
  expect(send.stop()).toBe(false);
});

it("passes through a failed prerequisite without mislabelling the cause", async () => {
  const send = new SendPreparation();
  const error = new Error("fixture read failed");
  await expect(send.wait(Promise.reject(error))).rejects.toBe(error);
  send.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
