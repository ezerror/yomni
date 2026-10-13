import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ToolExecution, toolInputTarget } from "@modera/ui";

it.each([
  { query: "Today's headlines" },
  { url: "https://example.com/news" },
  { path: "src/index.ts" },
  { filePath: "src/main.ts" },
  { command: "git status" },
  { question: "Which project?" },
  { action: "list" },
])("shows invocation context before results arrive: %j", (input) => {
  const target = Object.values(input)[0];
  for (const state of ["running", "done", "failed", "interrupted"] as const) {
    const html = renderToStaticMarkup(
      createElement(ToolExecution, {
        name: "plugin_tool",
        title: "Tool",
        input,
        state,
        open: false,
      }),
    );
    expect(html).toContain('class="mu-tool-execution-target"');
    expect(html).toContain(
      renderToStaticMarkup(
        createElement(
          "strong",
          {
            className: "mu-tool-execution-target",
            title: target,
          },
          createElement("span", null, target),
        ),
      ),
    );
    expect(html).toContain('aria-expanded="false"');
  }
});

it("keeps an explicit plugin target and falls back for a blank target", () => {
  const props = {
    name: "plugin_tool",
    title: "Tool",
    input: { query: "input" },
    state: "running" as const,
    open: false,
  };
  expect(
    renderToStaticMarkup(
      createElement(ToolExecution, { ...props, target: "custom" }),
    ),
  ).toContain("><span>custom</span></strong>");
  expect(
    renderToStaticMarkup(
      createElement(ToolExecution, { ...props, target: " " }),
    ),
  ).toContain("><span>input</span></strong>");
});

it("avoids arbitrary input fields, inherited properties and structured values", () => {
  for (const input of [
    null,
    [],
    "raw",
    { token: "secret" },
    { query: {} },
    Object.create({ query: "inherited" }),
  ])
    expect(toolInputTarget(input)).toBe("");
  expect(toolInputTarget({ query: " ", path: "file.ts" })).toBe("file.ts");
  expect(toolInputTarget({ query: "x".repeat(500) })).toHaveLength(180);
  expect(toolInputTarget({ path: "folder/".repeat(50) + "file.ts" })).toBe(
    "folder/".repeat(50) + "file.ts",
  );
});
