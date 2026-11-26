import { expect, it, vi } from "vitest";
import { ReviewController, reviewController } from "../ui/review-controller";

it("retains first navigation until mount and coalesces concurrent opens to the latest file", async () => {
  const state = new ReviewController();
  let finish!: () => void;
  const open = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const first = state.navigate({ runId: "turn", path: "one.ts" }, open);
  const second = state.navigate(
    { runId: "turn", path: "todo.html", view: "preview" },
    open,
  );
  await Promise.resolve();
  expect(open).toHaveBeenCalledTimes(1);
  expect(state.getSnapshot().navigation).toMatchObject({
    path: "todo.html",
    view: "preview",
  });
  const panel = state.mount(true);
  finish();
  await Promise.all([first, second]);
  state.consume(1);
  expect(state.getSnapshot().navigation?.path).toBe("todo.html");
  state.consume(2);
  expect(state.getSnapshot().navigation).toBeUndefined();
  await state.navigate({ runId: "next", path: "three.ts" }, open);
  expect(open).toHaveBeenCalledTimes(1);
  panel.dispose();
  expect(state.getSnapshot().panels).toBe(0);
});
it("focuses a retained hidden panel and cleans up failed opens", async () => {
  const state = new ReviewController();
  const panel = state.mount(false);
  const open = vi.fn(async () => {});
  await state.navigate({ runId: "turn" }, open);
  expect(open).toHaveBeenCalledTimes(1);
  expect(state.getSnapshot().panels).toBe(1);
  panel.setActive(true);
  expect(state.getSnapshot().active).toBe(true);
  panel.dispose();
  await expect(
    state.navigate({ runId: "failed" }, async () => {
      throw Error("failed");
    }),
  ).rejects.toThrow();
  expect(state.getSnapshot().navigation).toBeUndefined();
});
it("isolates sessions and survives synchronous effect cleanup/replay", async () => {
  const a = reviewController("project:a"),
    b = reviewController("project:b");
  const stop = a.subscribe(() => {});
  stop();
  const again = a.subscribe(() => {});
  await Promise.resolve();
  expect(reviewController("project:a")).toBe(a);
  a.mount(true);
  expect(b.getSnapshot().panels).toBe(0);
  again();
  const c = reviewController("project:c");
  c.subscribe(() => {})();
  await Promise.resolve();
  expect(reviewController("project:c")).not.toBe(c);
});
