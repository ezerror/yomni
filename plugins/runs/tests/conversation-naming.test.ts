import { afterEach, expect, it, vi } from "vitest";
import type { Conversation, ModelProfile, StartRunInput } from "../src/domain";
import { ConversationNaming } from "../src/conversation-naming";

function setup(native = false) {
  const conversation = {
    id: "chat",
    titleOrigin: "first-message",
    title: "原问题",
    messages: [
      {
        id: "one",
        role: "user",
        content: "compiled private evidence",
        contextMode: "compiled",
        contextInput: "原问题",
      },
    ],
    run: { startMessageId: "one" },
  } as unknown as Conversation;
  const input = { selection: { model: "example" } } as StartRunInput;
  const profile = {
    id: "source",
    connection: { kind: native ? "agent" : "api" },
  } as ModelProfile;
  const account = {
    id: "same",
    enabled: true,
    models: ["example"],
    nativeProfileId: profile.id,
    connection: { kind: "account" },
  } as ModelProfile;
  const profiles = vi.fn(async () => [account]);
  const complete = vi.fn(async () => ({ text: "“检查工具栏布局”" }));
  const apply = vi.fn(async () => true);
  const tasks: Promise<void>[] = [];
  const controller = new AbortController();
  const naming = new ConversationNaming({
    signal: controller.signal,
    profiles,
    complete,
    apply,
    track: (task) => tasks.push(task),
  });
  return {
    profiles,
    complete,
    apply,
    controller,
    account,
    start: (patch = {}) =>
      naming.start(
        { ...conversation, ...patch },
        input,
        profile,
        controller.signal,
      ),
    drain: () => Promise.all(tasks),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("uses only the original question and the selected model, at most once", async () => {
  const f = setup();
  const naming = f.start()!;
  naming.finish();
  await f.drain();
  expect(f.complete).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ modelId: "source/example", prompt: "原问题" }),
    expect.any(AbortSignal),
  );
  expect(f.apply).toHaveBeenCalledExactlyOnceWith(
    "chat",
    "one",
    "检查工具栏布局",
    "generated",
  );
  expect(f.start({ run: { startMessageId: "later" } })).toBeUndefined();
  expect(f.start({ titleOrigin: "manual" })).toBeUndefined();
  expect(f.start({ scheduledSource: {} })).toBeUndefined();
});

it("prefers a native title without a model request and skips placeholders", async () => {
  const f = setup(true);
  const naming = f.start()!;
  naming.accept("New chat");
  naming.accept("New session - 2026-12-15T08:00:00Z");
  naming.accept("检查布局");
  naming.finish();
  await f.drain();
  expect(f.apply).toHaveBeenCalledExactlyOnceWith(
    "chat",
    "one",
    "检查布局",
    "agent",
  );
  expect(f.complete).not.toHaveBeenCalled();
});

it("uses only the paired account when a CLI lacks a title", async () => {
  const f = setup(true);
  f.start()!.finish();
  await f.drain();
  expect(f.complete).toHaveBeenCalledWith(
    expect.objectContaining({ modelId: "same/example" }),
    expect.anything(),
  );
  const other = setup(true);
  other.profiles.mockResolvedValue([
    { ...other.account, nativeProfileId: "different" },
  ]);
  other.start()!.finish();
  await other.drain();
  expect(other.complete).not.toHaveBeenCalled();
});

it("lets an agent title win even if generation is already in flight", async () => {
  vi.useFakeTimers();
  const f = setup(true);
  let release!: (value: { text: string }) => void;
  f.complete.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const naming = f.start()!;
  await vi.advanceTimersByTimeAsync(5100);
  naming.accept("Native");
  release({ text: "Late result" });
  await f.drain();
  expect(f.apply).toHaveBeenCalledExactlyOnceWith(
    "chat",
    "one",
    "Native",
    "agent",
  );
});

it("retains the first message on unavailable, invalid or cancelled generation", async () => {
  for (const scenario of ["invalid", "failed", "cancelled"]) {
    const f = setup();
    if (scenario === "invalid")
      f.complete.mockResolvedValue({ text: "Explanation\nTitle" });
    if (scenario === "failed")
      f.complete.mockRejectedValue(new Error("offline"));
    f.start();
    if (scenario === "cancelled") f.controller.abort();
    await f.drain();
    expect(f.apply).not.toHaveBeenCalled();
  }
});
