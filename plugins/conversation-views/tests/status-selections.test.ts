import { expect, it, vi } from "vitest";
import { createStatusSelections } from "../ui/features/chat/status-selections";

it("keeps a visible selection stable when a staged editor reports its model", () => {
  let visible = "current";
  let publishDock: (() => void) | undefined;
  const detach = vi.fn();
  const models = createStatusSelections((listener) => {
    publishDock = listener;
    return detach;
  });
  models.update("current", "local", false);
  const initial = models.get(visible);
  let snapshot = initial;
  const changed = vi.fn();
  const stop = models.subscribe(() => {
    const next = models.get(visible);
    if (next === snapshot) return;
    snapshot = next;
    changed(next);
  });
  models.update("preparing", "cli", true);
  models.update("current", "local", false);
  expect(models.get(visible)).toBe(initial);
  expect(changed).not.toHaveBeenCalled();
  visible = "preparing";
  publishDock?.();
  expect(changed).toHaveBeenCalledWith({ profileId: "cli", remoteWorkspace: true });
  models.update(visible, "cli", false);
  expect(changed).toHaveBeenLastCalledWith({ profileId: "cli", remoteWorkspace: false });
  stop();
  expect(detach).toHaveBeenCalledOnce();
  models.update(visible, "other", undefined);
  expect(changed).toHaveBeenCalledTimes(2);
});
