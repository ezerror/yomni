import { expect, it, vi } from "vitest";
import { AgentToolsClient } from "@anypal/plugin-sdk/agent-tools";
import { RunToolExecutors } from "../src/run-tool-executors";

it("reads enabled catalog metadata without a conversation or an execution lease", async () => {
  const signal = new AbortController().signal;
  const catalog = vi.fn(async () => ({
    tools: [
      { enabled: true, definition: { id: "read", title: "Read" } },
      { enabled: false, definition: { id: "disabled", title: "Disabled" } },
    ],
  }));
  const execution = vi.fn(() => {
    throw new Error("No active run");
  });
  const executors = new RunToolExecutors(
    () =>
      new AgentToolsClient({
        catalog: { call: catalog } as never,
        execution: { call: execution } as never,
      }),
    signal,
  );
  expect(await executors.availableDefinitions(undefined, signal)).toEqual([
    { id: "read", title: "Read" },
  ]);
  expect(catalog).toHaveBeenLastCalledWith(
    "settings",
    { scope: {} },
    { signal },
  );
  await executors.availableDefinitions("project", signal);
  expect(catalog).toHaveBeenLastCalledWith(
    "settings",
    { scope: { projectId: "project" } },
    { projectId: "project", signal },
  );
  expect(execution).not.toHaveBeenCalled();
  await executors.close();
  expect(execution).not.toHaveBeenCalled();
});
