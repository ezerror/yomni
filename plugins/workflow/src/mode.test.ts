import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WorkflowStore } from "./store";

it("applies a new-conversation mode to the first run only", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-workflow-mode-"));
  try {
    const store = new WorkflowStore(directory);
    await store.setMode("project", "", true);
    expect(await store.modeForRun("project", "first")).toBe(true);
    expect(store.mode("project", "first")).toBe(true);
    expect(store.mode("project", "")).toBe(false);
    expect(await store.modeForRun("project", "second")).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
