import { describe, expect, it, vi } from "vitest";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts";
import { ConversationTerminals } from "../src/conversation-terminal";

function fixture() {
  const lifetime = new AbortController();
  const doc = {
    id: "worker",
    projectId: "project",
    title: "Scoped task",
    messages: [
      { id: "m1", role: "assistant", content: "done\u001b]52;c;hidden\u0007" },
    ],
    delegateExecution: {
      selection: {
        profileId: "local",
        model: "model",
        reasoningEffort: "default",
      },
    },
    scheduledSource: { owner: "scheduler", taskId: "1", workbenchId: "board" },
  } as unknown as ConversationWorkflowSnapshot;
  const panels = { open: vi.fn(async () => {}), revealTask: vi.fn(async () => {}) };
  const submit = vi.fn(async () => ({ runId: "next" }));
  const bound = {
    projectId: "project",
    sessionId: "worker",
    signal: lifetime.signal,
    runId: "",
  };
  const query = vi.fn(async () => doc);
  const host = {
    panels,
    signal: lifetime.signal,
    services: {
      terminalConversationInput: { call: submit },
      terminalConversations: { call: query },
    },
  } as unknown as PluginContext;
  return {
    lifetime,
    doc,
    panels,
    submit,
    bound,
    service: new ConversationTerminals(host),
    query,
  };
}

describe("task conversation terminal", () => {
  it("only its owner can open the target's panel and it reopens with the same resource", async () => {
    const { service, panels, bound } = fixture();
    const context = {
      ...bound,
      caller: "scheduler",
    } as unknown as ServiceCallContext;
    await expect(
      service.open({ ...context, caller: "unrelated" }),
    ).rejects.toThrow("another provider");
    const first = await service.open(context);
    const second = await service.open(context);
    expect(first).toEqual(second);
    await service.open(context, true);
    expect(panels.revealTask).toHaveBeenCalledWith("yomni.terminal.panel", JSON.stringify({ conversationTerminal: "worker" }),
      { taskId: "1", workbenchId: "board" });
    expect(panels.open.mock.calls[0]).toEqual(panels.open.mock.calls[1]);
    await expect(service.prepare("other", bound)).rejects.toThrow(
      "its task conversation",
    );
  });

  it("terminal input uses the bound model and ordinary conversation submission and detaching retains the run", async () => {
    const { service, submit, bound, lifetime } = fixture();
    const view = await service.prepare("worker", bound);
    const port = view.port(false);
    expect(port.snapshot().raw).toContain("done");
    expect(port.snapshot().raw).not.toContain("hidden");
    port.write("continue\r");
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]).toEqual([
      "start",
      expect.objectContaining({
        sessionId: "worker",
        content: "continue",
        selection: expect.objectContaining({ model: "model" }),
      }),
      expect.objectContaining({ projectId: "project", sessionId: "worker" }),
    ]);
    port.close();
    port.write("discarded\r");
    expect(port.snapshot().alive).toBe(false);
    expect(submit).toHaveBeenCalledTimes(1);
    const reopened = (await service.prepare("worker", bound)).port(false);
    expect(reopened.snapshot().raw).toContain("done");
    lifetime.abort();
    expect(reopened.snapshot().alive).toBe(false);
  });
});
