import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { ToolCard } from "../ui/features/chat/ToolCard";
import { toolSetupSettingsTarget } from "../ui/features/chat/tool-setup";

vi.mock("@yomni/ui-runtime", () => ({
  ToolResultLink: () => null,
  ApplicationContribution: () => {
    throw new Error("Settings must not mount before the user opens them");
  },
  usePluginUi: () => ({
    projectId: "project",
    sessionId: "side-chat",
    resolveProjectId: (projectId: string) => projectId,
  }),
}));

const call: ToolCall = { id: "call-1", name: "remote_lookup", input: {} };
const result: ChatMessage = {
  id: "message-1",
  role: "tool",
  toolCallId: call.id,
  createdAt: "",
  outcome: "failed",
  content: JSON.stringify({
    error: "Internal provider message",
    code: "TOOL_SETUP_REQUIRED",
    toolSetup: { kind: "sign-in", page: "instance:source.one" },
  }),
  toolProvenance: { owner: "plugin.tools", tool: call.name, version: "1" },
};

it("matches the original tool call and reads the settings owner from its provenance", () => {
  expect(toolSetupSettingsTarget(call, result)).toEqual({
    owner: "plugin.tools",
    page: "instance:source.one",
  });
  const { toolProvenance: _provenance, ...remoteResult } = result;
  expect(toolSetupSettingsTarget(call, remoteResult)).toBeUndefined();
  expect(toolSetupSettingsTarget({ ...call, id: "other" }, result)).toBeUndefined();
  expect(toolSetupSettingsTarget({ ...call, name: "other" }, result)).toBeUndefined();
  expect(toolSetupSettingsTarget(call, { ...result, role: "assistant" })).toBeUndefined();
  const content = result.content.replace("instance:source.one", "https://example.invalid");
  expect(toolSetupSettingsTarget(call, { ...result, content })).toBeUndefined();
  const tooLong = result.content.replace("source.one", "x".repeat(130));
  expect(toolSetupSettingsTarget(call, { ...result, content: tooLong })).toBeUndefined();
  const noReason = result.content.replace('"error":"Internal provider message",', "");
  expect(toolSetupSettingsTarget(call, { ...result, content: noReason })).toBeUndefined();
});

it("renders the settings action inside the expanded failed tool card with localized guidance", async () => {
  const locale = createInstance();
  await locale.init({ lng: "en", resources: { en: { translation: {} } } });
  const render = (message: ChatMessage) => renderToStaticMarkup(
    <I18nextProvider i18n={locale}>
      <ToolCard
        call={call}
        message={message}
        label="Remote lookup"
        state="failed"
        zh={false}
        open
        onToggle={() => {}}
      />
    </I18nextProvider>,
  );
  const valid = render(result);
  expect(valid).toContain("Sign in to the tool’s service connection, then retry your request.");
  expect(valid).toMatch(/<button[^>]*>Open connection<\/button>/);
  expect(valid).not.toContain("Internal provider message");

  const unavailable = render({
    ...result,
    content: JSON.stringify({ error: "MCP_RESULT_UNAVAILABLE: No response." }),
  });
  expect(unavailable).not.toContain("Open connection");
});
