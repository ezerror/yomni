import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const fixtures = JSON.parse(
  readFileSync(
    new URL("../src/tool-gallery-fixtures.json", import.meta.url),
    "utf8",
  ),
) as {
  definitions: { id: string }[];
  fixtures: { id: string; tool: string }[];
};

test("filesystem cut preview shows both files and never labels applied output as preview-only", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/#/components/tools/filesystem_copy");
  const panel = page.locator(".tools-fixture-preview");
  await expect(
    panel.getByText("src/theme.ts", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    panel.getByText("src/legacy-theme.ts", { exact: true }).first(),
  ).toBeVisible();
  await expect(panel.locator(".yomni-agent-diff")).toHaveCount(2);
  await expect(panel).not.toContainText("仅预览，尚未修改文件");
  await panel.screenshot({
    path: "test-results/tool-visuals/filesystem-copy.png",
  });
  expect(errors).toEqual([]);
});

test("tool result typography follows theme sizes and code font", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "packages/ui-appearance",
      JSON.stringify({
        typography: {
          uiSize: 18,
          codeSize: 17,
          codeFont: "consolas",
          lineHeight: 1.8,
        },
      }),
    ),
  );
  await page.goto("/#/components/tools/filesystem_read");
  await expect(page.locator(".yomni-result-compact-output")).toHaveCSS(
    "font-size",
    "16px",
  );
  await page.getByRole("combobox", { name: "结果场景", exact: true }).click();
  await page.getByRole("option", { name: "file-content", exact: true }).click();
  await expect(page.locator(".yomni-result-source-content")).toHaveCSS(
    "font-size",
    "17px",
  );
  await expect(page.locator(".yomni-result-source-content")).toHaveCSS(
    "font-family",
    "Consolas, monospace",
  );
  await expect(page.locator(".yomni-result-source-content")).toHaveCSS(
    "line-height",
    "30.6px",
  );
  await page.goto("/#/components/tools/terminal_execute");
  await expect(page.locator(".yomni-agent-console pre").first()).toHaveCSS(
    "font-size",
    "17px",
  );
  await expect(page.locator(".yomni-agent-console pre").first()).toHaveCSS(
    "line-height",
    "30.6px",
  );
  await expect(page.locator(".yomni-agent-console small").first()).toHaveCSS(
    "font-size",
    "15px",
  );
  await expect(
    page.getByRole("textbox", { name: "终端输入", exact: true }),
  ).toBeEditable();
  await expect
    .poll(() =>
      page.locator(".yomni-agent-terminal-input").evaluate((node) => {
        const field = node.querySelector("input")!.getBoundingClientRect(),
          row = node.getBoundingClientRect();
        return field.width / row.width;
      }),
    )
    .toBeGreaterThan(0.7);

  await page.goto("/#/components/tools/filesystem_replace_edit");
  await expect(page.locator(".yomni-agent-diff-cell").first()).toHaveCSS(
    "font-size",
    "16px",
  );
  await expect(page.locator(".yomni-agent-diff-cell").first()).toHaveCSS(
    "font-family",
    "Consolas, monospace",
  );
  await expect(page.locator(".yomni-agent-diff-cell").first()).toHaveCSS(
    "line-height",
    "28.8px",
  );
});

for (const theme of ["light", "dark"])
  for (const execution of ["standard"]) {
    test(`alternate tool scenarios retain content in ${theme}/${execution}`, async ({
      page,
    }) => {
      await page.addInitScript(
        ({ theme, execution }) => {
          localStorage.setItem("packages/ui-mode", theme);
          localStorage.setItem(
            "packages/ui-appearance",
            JSON.stringify({ execution }),
          );
        },
        { theme, execution },
      );
      for (const [tool, scenario, content] of [
        ["filesystem_read", "file-content", "export const theme"],
        ["browser_devtools", "cookie-list", "session"],
        ["browser_devtools", "cookie-delete", "已删除 Cookie"],
        ["browser_devtools", "console", "App initialized"],
        ["grep_search", "empty-search", "没有匹配内容"],
      ]) {
        await page.goto(`/#/components/tools/${tool}`);
        await page
          .getByRole("combobox", { name: "结果场景", exact: true })
          .click();
        await page.getByRole("option", { name: scenario, exact: true }).click();
        const result = page.locator(
          ".tools-fixture-preview .yomni-tool-execution",
        );
        await expect(result).toHaveAttribute("data-variant", execution);
        await expect(result).toContainText(content);
        await expect(result.locator(".yomni-tool-execution-body")).toBeVisible();
        await expect
          .poll(() =>
            result.evaluate((node) => {
              const edge = node.getBoundingClientRect().right;
              return Math.max(
                ...Array.from(
                  node.querySelectorAll(
                    ".yomni-tool-execution-detail, .yomni-tool-execution-body, .yomni-result-output-caption",
                  ),
                ).map((child) => child.getBoundingClientRect().right - edge),
              );
            }),
          )
          .toBeLessThan(1);
        await result.screenshot({
          path: `test-results/tool-visuals/${theme}-${execution}-${scenario}.png`,
        });
      }
    });
  }

test("every tool exposes running, failed and interrupted states without stale success", async ({
  page,
}) => {
  test.setTimeout(180000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const pluginTools = new Set([
    "ask_user_question",
    "terminal_execute",
    "terminal_session",
    "web_search",
    "web_fetch",
    "filesystem_create",
    "filesystem_replace_edit",
    "filesystem_copy",
    "filesystem_batch_edit",
    "todo_manage",
  ]);
  for (const tool of fixtures.definitions) {
    await page.goto(`/#/components/tools/${tool.id}`);
    for (const [label, state] of [
      ["持续等待", "running"],
      ["执行失败", "failed"],
      ["已中断", "interrupted"],
    ]) {
      await page
        .getByRole("combobox", { name: "执行状态", exact: true })
        .click();
      await page.getByRole("option", { name: label, exact: true }).click();
      const execution = page.locator(
        ".tools-fixture-preview .yomni-tool-execution",
      );
      await expect(execution).toHaveAttribute("data-state", state);
      if (state === "running" && !pluginTools.has(tool.id))
        await expect(
          execution.locator(".yomni-tool-execution-live"),
        ).toBeVisible();
      if (state === "failed")
        await expect(execution.getByRole("alert").first()).toContainText(
          "失败",
        );
      if (state !== "running" && tool.id === "terminal_execute")
        await expect(
          execution.getByRole("textbox", { name: "终端输入", exact: true }),
        ).toHaveCount(0);
    }
  }
  expect(errors).toEqual([]);
});

test("every registered tool has its own live preview without renderer errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const definition of fixtures.definitions) {
    await page.goto(`/#/components/tools/${definition.id}`);
    const panel = page.locator(".tools-fixture-preview");
    await expect(panel).toHaveCount(1);
    await expect(panel.locator(".yomni-tool-execution")).toBeVisible();
    if (definition.id === "ask_user_question")
      await expect(
        panel.getByRole("textbox", { name: "补充回答" }),
      ).toBeEditable();
    if (definition.id === "terminal_execute")
      await expect(
        panel.getByRole("textbox", { name: "终端输入" }),
      ).toBeEditable();
  }
  expect(errors).toEqual([]);
});

test("file, search and browser results retain source navigation and semantic fields", async ({
  page,
}) => {
  await page.goto("/#/components/tools/filesystem_read");
  await expect(
    page
      .locator(".yomni-result-directory-list")
      .getByRole("link", { name: "App.tsx" }),
  ).toHaveAttribute("href", "./src/App.tsx");
  await expect(
    page.locator(".yomni-result-directory-list").getByText("components"),
  ).toBeVisible();
  await page.goto("/#/components/tools/grep_search");
  await expect(
    page.locator(".yomni-result-match-location").first().getByRole("link"),
  ).toHaveAttribute("href", "./src/theme.ts");
  await expect(page.locator(".yomni-result-search-line > span").first()).toHaveText(
    "1",
  );
  await page.goto("/#/components/tools/browser_list");
  await expect(
    page.locator(".yomni-result-browser-tab-results .yomni-result-active"),
  ).toHaveCount(1);
  await expect(
    page.locator(".yomni-result-browser-tab-results").getByRole("link").first(),
  ).toHaveAttribute("href", "https://example.com/design");
  await page.goto("/#/components/tools/browser_devtools");
  await expect(
    page.locator(".yomni-result-element-results").getByText("12", { exact: true }),
  ).toBeVisible();
  await page.goto("/#/components/tools/browser_press_key");
  await expect(page.locator(".yomni-result-browser-action-result")).toContainText(
    "Control+Enter",
  );
});

test("tool interaction replay waits for input and reflects cancellation", async ({
  page,
}) => {
  await page.goto("/#/components/tools/ask_user_question");
  const panel = page.locator(".tools-fixture-preview");
  await panel.getByRole("textbox", { name: "补充回答" }).fill("先保留现有布局");
  await panel.getByRole("button", { name: "提交回答" }).click();
  await expect(panel.getByRole("textbox", { name: "补充回答" })).toHaveValue(
    "先保留现有布局",
  );
  await expect(panel.getByRole("textbox", { name: "补充回答" })).toBeDisabled();
  await page.getByRole("button", { name: "重放过程" }).click();
  await expect(panel.getByRole("textbox", { name: "补充回答" })).toBeEditable();
  await panel.getByRole("button", { name: "取消回答" }).click();
  await expect(panel).toContainText("已取消，本次没有提供答案");
  await page.goto("/#/components/tools/terminal_execute");
  await panel.getByRole("textbox", { name: "终端输入" }).fill("n");
  await panel.getByRole("button", { name: "发送", exact: true }).click();
  await expect(panel.locator(".yomni-tool-execution")).toHaveAttribute(
    "data-state",
    "interrupted",
  );
});

test("tool surfaces follow dark mode instead of retaining white cards", async ({
  page,
}) => {
  await page.goto("/#/components/tools/web_search");
  await page.getByRole("tab", { name: "深色", exact: true }).click();
  await expect(page.locator(".site-root")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(page.locator(".yomni-tool-execution-detail")).toHaveCSS(
    "background-color",
    "rgb(23, 25, 29)",
  );
  await expect(page.locator(".yomni-tool-execution")).toHaveCSS(
    "color",
    "rgb(236, 237, 240)",
  );
  await page.screenshot({ path: "test-results/tool-dark.png", fullPage: true });
});

test("all tool scenarios produce inspectable preview captures", async ({
  page,
}) => {
  test.setTimeout(120000);
  for (const fixture of fixtures.fixtures) {
    await page.goto(`/#/components/tools/${fixture.tool}`);
    const scenarios = fixtures.fixtures.filter(
      (item) => item.tool === fixture.tool,
    );
    if (scenarios.length > 1) {
      await page
        .getByRole("combobox", { name: "结果场景", exact: true })
        .click();
      await page
        .getByRole("option", {
          name: fixture.id === fixture.tool ? "默认场景" : fixture.id,
          exact: true,
        })
        .click();
    }
    const result = page.locator(".tools-fixture-preview");
    await expect(result.locator(".yomni-tool-execution")).toBeVisible();
    await expect
      .poll(() =>
        result.evaluate((node) => node.scrollWidth - node.clientWidth),
      )
      .toBeLessThan(2);
    await result.screenshot({
      path: `../artifacts/ui-migration-review/all-tools/${fixture.id}.png`,
    });
  }
});
