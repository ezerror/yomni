import { expect, it, vi } from "vitest";
import { ApprovalModeState } from "../apps/desktop/src/renderer/src/features/settings/approval-mode-state";

it("retains full access while a newly mounted composer refreshes permissions", async () => {
  const state = new ApprovalModeState();
  await state.refresh(async () => "full");
  const listener = vi.fn();
  const unsubscribe = state.subscribe(listener);
  let resolve!: (mode: "full") => void;
  const pending = state.refresh(() => new Promise((done) => (resolve = done)));
  expect(state.getSnapshot()).toBe("full");
  resolve("full");
  await pending;
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

it("shares overlapping reads and publishes permission changes to all consumers", async () => {
  const state = new ApprovalModeState();
  const first = vi.fn();
  const second = vi.fn();
  state.subscribe(first);
  state.subscribe(second);
  const read = vi.fn(async () => "smart" as const);
  await Promise.all([state.refresh(read), state.refresh(read)]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(state.getSnapshot()).toBe("smart");
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
});

it("does not overwrite a newly saved mode with an older pending read", async () => {
  const state = new ApprovalModeState();
  let resolve!: (mode: "full") => void;
  const pending = state.refresh(() => new Promise((done) => (resolve = done)));
  state.set("smart");
  resolve("full");
  await pending;
  expect(state.getSnapshot()).toBe("smart");
});

it("keeps the last mode after a failed refresh and permits a retry", async () => {
  const state = new ApprovalModeState();
  state.set("full");
  await expect(
    state.refresh(async () => {
      throw new Error("Disconnected");
    }),
  ).rejects.toThrow("Disconnected");
  expect(state.getSnapshot()).toBe("full");
  await state.refresh(async () => "ask");
  expect(state.getSnapshot()).toBe("ask");
});
