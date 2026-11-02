import { expect, it, vi } from "vitest";
import {
  InteractionService,
  type InteractionSource,
} from "../../../packages/plugin-host/src/interactions/interaction-service";
function source(id = "one") {
  return {
    id,
    owner: id,
    label: id,
    signal: new AbortController().signal,
    visible: () => true,
  } satisfies InteractionSource;
}
it("deduplicates only within the same source and enforces owner access", () => {
  const service = new InteractionService(() => {}),
    a = source(),
    b = source("two");
  service.show(a, "message", { key: "same", text: "a" });
  const id = service.show(b, "message", { key: "same", text: "b" });
  service.show(a, "message", { key: "same", text: "new" });
  expect(service.list().map((r) => r.text)).toEqual(["b", "new"]);
  expect(() => service.close(a, id)).toThrow("unavailable");
});
it("settles dialogs as cancellation and removes messages when the source is revoked", async () => {
  const service = new InteractionService(() => {}),
    controller = new AbortController(),
    a = { ...source(), signal: controller.signal };
  const result = service.dialog(a, "confirm", {
    title: "Confirm",
    description: "Requested by files",
  });
  expect(service.list()[0]?.description).toBe("Requested by files");
  service.show(a, "message", { text: "pending" });
  controller.abort();
  expect(await result).toBeNull();
  expect(service.list()).toEqual([]);
});
it("keeps inactive dialogs queued and validates returned values", async () => {
  const service = new InteractionService(() => {});
  let visible = false;
  const a = { ...source(), visible: () => visible };
  const result = service.dialog(a, "prompt", { title: "Name" });
  expect(service.list()).toEqual([]);
  visible = true;
  const id = service.list()[0]!.id;
  expect(() => service.respond(id, true)).toThrow("Invalid");
  service.respond(id, "");
  expect(await result).toBe("");
});
it("retains all toasts and removes automatic expiry timers on closure", async () => {
  vi.useFakeTimers();
  try {
    const service = new InteractionService(() => {}),
      a = source();
    for (let i = 0; i < 5; i++)
      service.show(a, "toast", { text: String(i), durationMs: 1000 });
    expect(service.list()).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.list()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("shows only one dialog per window across different sources", async () => {
  const service = new InteractionService(() => {});
  const first = service.dialog(source("a"), "confirm", { title: "a" });
  const second = service.dialog(source("b"), "confirm", { title: "b" });
  expect(service.list().map((i) => i.title)).toEqual(["a"]);
  service.respond(service.list()[0]!.id, true);
  expect(await first).toBe(true);
  expect(service.list().map((i) => i.title)).toEqual(["b"]);
  service.respond(service.list()[0]!.id, false);
  expect(await second).toBe(false);
});
