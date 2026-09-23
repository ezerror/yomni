import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { manifest as browser } from "@modera-fixtures/browser/src/index";
import { manifest as workspace } from "@modera-fixtures/workspace/src/index";
import { manifest as search } from "@modera-fixtures/search/src/index";
import { manifest as terminal } from "@modera-fixtures/terminal/src/index";
import { manifest as todo } from "@modera-fixtures/todo/src/index";
import { manifest as question } from "@modera-fixtures/interaction/src/index";
import { manifest as web } from "@modera-fixtures/websearch/src/index";
import { searchUi } from "@modera-fixtures/websearch/src/search";
import { fetchUi } from "@modera-fixtures/websearch/src/fetch-ui";
import { writeUi } from "@modera-fixtures/workspace/src/ui";
import { todoUi } from "@modera-fixtures/todo/src/ui";
import { terminalUi } from "@modera-fixtures/terminal/src/ui";
import { sessionUi } from "@modera-fixtures/terminal/src/session-ui";
import { questionUi } from "@modera-fixtures/interaction/src/ui";
import { samples, extraSamples, markdown } from "./samples";
export async function collect() {
  const definitions = [
    web,
    browser,
    workspace,
    search,
    terminal,
    todo,
    question,
  ].flatMap((m) => m.tools ?? []);
  const ajv = new Ajv({ strict: false });
  const sessions = { logs: {}, snapshot: () => undefined };
  const interactive = {
    snapshot: () => ({
      ...samples.terminal_execute.output,
      status: "running",
      interactive: true,
      inputReady: true,
      output: "Preparing build…\nContinue? [y/n]",
    }),
  };
  const questions = {
    snapshot: () => ({ question: samples.ask_user_question.input }),
  };
  const uis = [
    searchUi,
    fetchUi,
    ...writeUi(),
    ...todoUi(async () => ({})),
    ...terminalUi(sessions as never, interactive as never),
    sessionUi(),
    questionUi(questions as never),
  ].filter((ui) => ui.slot === "tool.result");
  const fixtures = [];
  for (const definition of definitions) {
    if (!definition.presentation || !samples[definition.id])
      throw new Error(`Missing presentation/fixture: ${definition.id}`);
    fixtures.push({
      id: definition.id,
      tool: definition.id,
      ...samples[definition.id],
    });
  }
  fixtures.push(...extraSamples);
  fixtures.find((f) => f.tool === "browser_screenshot").images = [
    {
      mimeType: "image/png",
      data: readFileSync("core/tools/tool-gallery/screenshot.png").toString(
        "base64",
      ),
    },
  ];
  for (const fixture of fixtures) {
    const definition = definitions.find((d) => d.id === fixture.tool)!;
    if (!ajv.validate(definition.inputSchema, fixture.input))
      throw new Error(`${fixture.id}: ${ajv.errorsText()}`);
    const ui = uis.find((item) => item.toolNames?.includes(fixture.tool));
    if (!ui) continue;
    const tool = { name: fixture.tool, input: fixture.input };
    const request = {
      id: ui.id,
      sessionId: "gallery",
      toolCallId: "gallery-call",
      locale: "zh-CN",
      tool,
    };
    const context = {
      sessionId: "gallery",
      runId: "gallery",
      signal: new AbortController().signal,
    };
    fixture.view = await ui.render(
      { ...request, tool: { ...tool, result: JSON.stringify(fixture.output) } },
      context,
    );
    try {
      fixture.pendingView = await ui.render(request, context);
    } catch {
      /* No live view: production fallback is displayed. */
    }
  }
  return { definitions, fixtures, markdown };
}
