import { expect, test, vi } from "vitest";
import type { PluginRegistration } from "@yomni/plugin-sdk";
import { registerReviewPanel } from "../src/ui";
import type { ReviewCommands } from "../src/commands/review";
import type { WorkspaceChangeReview } from "../src/run-changes";

test("the turn indicator opens only its active review through a UI action", async () => {
  const ui: Parameters<PluginRegistration["ui"]["register"]>[0][] = [];
  const open = vi.fn(async () => {});
  const review = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    files: [{ path: "a.ts", added: 1, removed: 0 }],
    added: 1,
    removed: 0,
  };
  registerReviewPanel(
    {
      ui: { register: (entry) => ui.push(entry) },
      context: { panels: { open } },
    } as unknown as PluginRegistration,
    {} as ReviewCommands,
    { activeReview: () => review } as unknown as WorkspaceChangeReview,
  );
  const indicator = ui.find((entry) => entry.id === "yomni.git.indicator")!;
  expect(indicator.commands).toBeUndefined();
  expect(indicator.actions).toEqual(["open"]);
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "user-interface",
    signal: new AbortController().signal,
  };
  await indicator.act?.(
    { id: "open", value: "other" },
    context,
    { id: indicator.id, sessionId: "session", locale: "zh" },
  );
  expect(open).not.toHaveBeenCalled();
  await indicator.act?.(
    { id: "open", value: "run" },
    context,
    { id: indicator.id, sessionId: "session", locale: "zh" },
  );
  expect(open).toHaveBeenCalledWith(
    "yomni.git.panel",
    JSON.stringify({ runId: "run" }),
    context,
  );
});
