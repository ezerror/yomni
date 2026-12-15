import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { UiProvider } from "@yomni/ui/provider";
import { ConversationDisclosureContext } from "../ui/features/chat/conversation-disclosure";
import { ToolTimeline } from "../ui/features/chat/ToolTimeline";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, options?: { count?: number }) => key + (options?.count ?? ""),
  }),
}));
vi.mock("@yomni/ui-runtime", () => ({
  usePluginUi: () => ({ toolsReady: true, tools: [] }),
  ToolPresentationSlot: ({ callId, fallback, open }: { callId: string; fallback: ReactNode; open: boolean }) =>
    callId === "custom" || callId === "question" ? <span>plugin-{callId}:{String(open)}</span> : fallback,
}));
vi.mock("../ui/features/chat/ToolApprovalScope", () => ({
  useDecisionReceipts: () => new Map(),
  usePendingToolCalls: () => new Set(["approval"]),
}));
vi.mock("../ui/features/chat/ToolCard", () => ({
  ToolCard: ({ call, open }: { call: ToolCall; open: boolean }) => (
    <span>{call.id}:{open ? "open" : "closed"}</span>
  ),
}));

function render(ids: string[], pending: string[], props: Partial<ComponentProps<typeof ToolTimeline>> = {}) {
  const calls = ids.map((id) => ({
    id,
    name: id === "question" ? "ask" : "cli.commandExecution",
    input: {},
  }));
  const results = new Map<string, ChatMessage>(
    ids.filter((id) => !pending.includes(id)).map((id) => [id, {
      id: id + "-result", role: "tool", toolCallId: id, content: "", createdAt: "", outcome: "completed",
    }]),
  );
  const html = renderToStaticMarkup(
    <UiProvider locale="en"><ConversationDisclosureContext.Provider value={{
      get: (level, id) => level === "tool" && id === "reading" ? true : undefined,
      set: () => {},
    }}>
      <ToolTimeline
        calls={calls}
        results={results}
        definitions={[{
          id: "ask", title: "Ask", description: "", requiredPermissions: [],
          inputSchema: {}, executionKind: "interaction",
        }]}
        running
        autoFollow={false}
        recentCallLimit={3}
        {...props}
      />
    </ConversationDisclosureContext.Provider></UiProvider>,
  );
  return { html, ids: Array.from(html.matchAll(/data-tool-call-id="([^"]+)"/g), (match) => match[1]) };
}

it("keeps the current action visible beside the latest calls without opening the running terminal", () => {
  const ids = ["first", "current", "a", "b", "c", "d"];
  const live = render(ids, ["current"], { groupOpen: true });
  expect(live.ids).toEqual(["current", "c", "d"]);
  expect(live.html).toContain("tools.group.showEarlier3");
  expect(live.html).toContain("current:closed");
  expect(render(ids, [], { running: false, groupOpen: true }).ids).toEqual(ids);
});

it("keeps earlier approvals, questions, reader choices, and the current search hit in order", () => {
  const ids = ["hidden", "approval", "question", "reading", "match", "a", "b", "c"];
  const result = render(ids, ["approval", "question"], {
    groupOpen: false,
    revealTool: { toolCallId: "match" },
  });
  expect(result.ids).toEqual(ids.slice(1));
  expect(result.html).toContain("tools.group.showEarlier1");
  expect(result.html).toContain("reading:open");
  expect(result.html).toContain("match:open");
});

it("shows a single group summary for settled CLI tools until details are opened", () => {
  const ids = ["a", "b", "c", "d"];
  const result = render(ids, [], { running: false });
  expect(result.html).toContain("Ran commands");
  expect(result.html).toContain('aria-expanded="false"');
  expect(result.ids).toEqual([]);
  expect(render(ids, [], { running: false, groupOpen: true }).ids).toEqual(ids);
});

it("keeps failed calls in CLI activity details without a failure tally on the summary", () => {
  const results = new Map<string, ChatMessage>([["command", {
    id: "result", role: "tool", toolCallId: "command", content: "", createdAt: "", outcome: "failed",
  }]]);
  const settings = { running: false, results };
  const collapsed = render(["command"], [], settings);
  expect(collapsed.html).toContain("Ran a command");
  expect(collapsed.html).not.toContain("yomni-agent-tool-failure-count");
  expect(render(["command"], [], { ...settings, groupOpen: true }).ids).toEqual(["command"]);
});

it("uses normalized progress as the group heading without showing its tool call", () => {
  const calls: ToolCall[] = [
    { id: "progress", name: "cli.provider/progress", input: {}, cliActivity: {
      kind: "progress", runningLabel: "Checking workspace", completedLabel: "Checked workspace",
    } },
    { id: "command", name: "cli.commandExecution", input: {} },
  ];
  const running = render(["progress", "command"], ["command"], { calls, groupOpen: true });
  expect(running.html).toContain("Checking workspace");
  expect(running.html).not.toContain("Checked workspace");
  expect(running.ids).toEqual(["command"]);

  const betweenCalls = render(["progress", "command"], [], { calls, currentActivity: true });
  expect(betweenCalls.html).toContain("Checking workspace");
  expect(betweenCalls.html).not.toContain("Checked workspace");
  expect(betweenCalls.html).toContain('data-activity-running="true"');

  const settled = render(["progress", "command"], [], { calls, groupOpen: true, running: false });
  expect(settled.html).toContain("Checked workspace");
  expect(settled.ids).toEqual(["command"]);
  expect(settled.html).not.toContain("data-activity-running");
});

it("uses the readable MCP name while a CLI call is running", () => {
  const call: ToolCall = {
    id: "search", name: "cli.codegraph/codegraph_explore", title: "codegraph/codegraph_explore",
    executionOrigin: "external-mcp", input: {},
  };
  const active = render([call.id], [call.id], { calls: [call] });
  expect(active.html).toContain("Codegraph explore");
  expect(active.html).not.toContain("codegraph/codegraph_explore");
});

it("renders plugin results and opens interactive contributions inside a collapsed group", () => {
  const calls = [{ id: "custom", name: "custom_tool", input: {} }, { id: "question", name: "ask", input: {} }];
  const result = render(["custom", "question"], ["question"], { calls, groupOpen: false });
  expect(result.html).toContain("yomni-agent-tool-list");
  expect(result.html).toContain("plugin-question:true");
  expect(result.html).toContain("plugin-custom:false");
  expect(result.html).not.toContain("yomni-agent-tool-group-toggle");
});

it("mounts a live plugin terminal for output tracking and respects a manual collapse", () => {
  const props: Partial<ComponentProps<typeof ToolTimeline>> = {
    calls: [{ id: "terminal", name: "workspace_terminal", input: {} }],
    definitions: [{
      id: "workspace_terminal", title: "Run", description: "", inputSchema: {},
      requiredPermissions: [], presentation: { kind: "terminal", icon: "terminal", tone: "slate" },
    }],
  };
  expect(render(["terminal"], ["terminal"], props).ids).toEqual(["terminal"]);
  expect(render(["terminal"], ["terminal"], { ...props, groupOpen: false }).ids).toEqual([]);
  expect(render(["terminal"], [], { ...props, running: false }).ids).toEqual([]);
});
