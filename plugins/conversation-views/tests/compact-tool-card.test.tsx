import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { UiProvider } from "@yomni/ui/provider";
import { createInstance } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { beforeAll, expect, it } from "vitest";
import { ToolOutput } from "../ui/features/chat/ToolOutput";
import { ToolCard } from "../ui/features/chat/ToolCard";

const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
});

const call: ToolCall = {
  id: "command-1",
  name: "cli.commandExecution",
  input: { command: "npm run verify", cwd: "D:/workspace/example" },
};

function commandCard(exitCode: number, open = true) {
  const message: ChatMessage = {
    id: "result-1",
    role: "tool",
    toolCallId: call.id,
    content: "Verification output",
    createdAt: "",
    outcome: exitCode ? "failed" : "completed",
    commandOutcome: { exitCode, durationMs: 300 },
  };
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <UiProvider locale="en">
        <ToolCard
          call={call}
          message={message}
          label="Run command"
          state={exitCode ? "failed" : "done"}
          zh={false}
          open={open}
          onToggle={() => {}}
        />
      </UiProvider>
    </I18nextProvider>,
  );
}

it("shows the CLI command output without the working directory or successful exit metrics", () => {
  const compact = commandCard(0);
  expect(compact).toContain('class="cli-command-activity"');
  expect(compact).toContain('aria-expanded="true"');
  expect(compact).toContain('class="cli-command-heading">Terminal output</div>');
  expect(compact).toContain("Verification output");
  expect(compact).not.toContain("Call details");
  expect(compact).toContain('class="cli-command-exit" role="status">Succeeded</small>');
  expect(compact).not.toContain("D:/workspace/example");
  expect(compact).not.toContain("Exit code 0");
  expect(compact).not.toContain("0.3 s");
});

it("keeps the actual failure code below the CLI output", () => {
  const failed = commandCard(7);
  expect(failed).toContain('data-state="failed"');
  expect(failed).toMatch(/Verification output.*class="cli-command-exit" role="status">Failed · Exit code 7<\/small>/s);
  expect(failed).not.toContain("0.3 s");
});

it("identifies a collapsed CLI failure before the command", () => {
  const failed = commandCard(7, false);
  expect(failed).toContain('aria-label="Command failed npm run verify Exit code 7"');
  expect(failed).toMatch(/>Command failed<\/span><span class="cli-command-preview"[^>]*>npm run verify<\/span>/);
});

it.each(["cli.codegraph/codegraph_explore", "cli.mcp__codegraph__codegraph_explore"])(
  "shows a readable CLI MCP title without dumping the arguments (%s)",
  (name) => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ToolCard
          call={{ id: "mcp-1", name, executionOrigin: "external-mcp", input: { query: "Find exported symbols" } }}
          label={name}
          state="done"
          zh={false}
          open={false}
          onToggle={() => {}}
        />
      </I18nextProvider>,
    );
    expect(html).toContain("Codegraph explore");
    expect(html).not.toContain("Find exported symbols");
    expect(html).not.toContain(name);
  },
);

it.each([
  ["cli.codegraph/codegraph_explore", "First line\n\n  ↳ <ToolCard>\nLast line"],
  ["cli.mcp__codegraph__codegraph_explore", JSON.stringify([
    { type: "text", text: "First line\n\n  ↳ <ToolCard>" },
    { type: "text", text: "Last line" },
  ])],
])("preserves line breaks and indentation in expanded CLI tool text (%s)", (name, content) => {
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <UiProvider locale="en">
        <ToolCard
          call={{ id: "mcp-1", name, executionOrigin: "external-mcp", input: {} }}
          message={{ id: "response", role: "tool", toolCallId: "mcp-1", content, createdAt: "" }}
          label={name}
          state="done"
          zh={false}
          open
          onToggle={() => {}}
        />
      </UiProvider>
    </I18nextProvider>,
  );
  expect(html).toContain('class="cli-tool-text-heading">Plain text</div>');
  expect(html).toContain("First line\n\n  ↳ &lt;ToolCard&gt;\nLast line");
  expect(html).not.toContain("First line\\n");
});

it("keeps archived answers readable without a registered question renderer", () => {
  const value = {
    answered: true,
    cancelled: false,
    responses: [
      { question: "Pick a format", selectedOptions: ["Markdown"], otherText: "Include examples", skipped: false },
      { question: "Anything else?", selectedOptions: [], otherText: "", skipped: true },
    ],
  };
  const markup = renderToStaticMarkup(
    <UiProvider locale="en">
      <ToolOutput kind="question" name="archived" value={value} zh={false} />
    </UiProvider>,
  );
  expect(markup).toContain("Pick a format");
  expect(markup).toContain("Markdown");
  expect(markup).toContain("Include examples");
  expect(markup).toContain("Skipped");
  expect(markup).not.toContain("selectedOptions");
  expect(markup).not.toContain("yomni-result-json");
});

it("shows the matching completed native tool patch once, without replacing the tool identity", () => {
  const edit: ToolCall = { id: "e", name: "edit", input: { path: "src/note.txt" } };
  const result: ChatMessage = {
    id: "receipt", role: "tool", content: "Edited", createdAt: "", toolCallId: "e", outcome: "completed",
    toolFileChange: { path: "src/note.txt", patch: "@@ -1 +1 @@\n-previous_unique\n+replacement_unique\n" },
  };
  const render = (message: ChatMessage) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <UiProvider locale="en">
        <ToolCard call={edit} message={message} label="Edit" state="done" zh={false} open onToggle={() => {}} />
      </UiProvider>
    </I18nextProvider>,
  );
  const html = render(result);
  expect(html.match(/replacement_unique/g)).toHaveLength(1);
  expect(html).toContain("previous_unique");
  expect(render({ ...result, toolCallId: "other" })).not.toContain("replacement_unique");
});
