import { expect, it, vi } from "vitest";
import {
  registerComposerSubmit,
  requestComposerSubmit,
} from "../src/renderer/src/app/composer-submit-requests";

it("routes submission only to the currently registered project and session", async () => {
  const first = vi.fn(async () => {});
  const removeFirst = registerComposerSubmit("project", "session", first);
  await expect(requestComposerSubmit("project", "other")).rejects.toThrow(
    "Composer unavailable",
  );
  await requestComposerSubmit("project", "session");
  expect(first).toHaveBeenCalledTimes(1);
  const second = vi.fn(async () => {});
  const removeSecond = registerComposerSubmit("project", "session", second);
  removeFirst();
  await requestComposerSubmit("project", "session");
  expect(second).toHaveBeenCalledTimes(1);
  removeSecond();
  await expect(requestComposerSubmit("project", "session")).rejects.toThrow(
    "Composer unavailable",
  );
});
