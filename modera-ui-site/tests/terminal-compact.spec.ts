import { resolve } from "node:path";
import { test, expect } from "@playwright/test";

test("compact terminal attention, input, tooltip and completion in both themes", async ({
  page,
}) => {
  for (const theme of ["浅色", "深色"]) {
    await page.goto("/#/components/tools/terminal_execute");
    await page.getByRole("tab", { name: theme, exact: true }).click();
    await page.getByRole("combobox", { name: "执行状态", exact: true }).click();
    await page.getByRole("option", { name: "持续等待", exact: true }).click();
    const panel = page.locator(".tools-fixture-preview");
    const card = panel.locator(".mu-agent-terminal");
    await expect(card).toHaveAttribute("data-awaiting-input", "true");
    await expect(panel.locator(".mu-terminal-attention")).toHaveText(
      "等待输入",
    );
    await expect(card.locator(".mu-agent-console-description")).toHaveCount(0);
    await expect(card).not.toContainText("PID");
    const input = panel.getByRole("textbox", { name: "终端输入", exact: true });
    await input.fill("y");
    expect(
      (await card.locator("form").boundingBox())!.height,
    ).toBeLessThanOrEqual(36);
    await input.focus();
    await panel.screenshot({
      path: `test-results/terminal-compact/${theme}.png`,
    });
    await panel.getByRole("button", { name: "发送", exact: true }).hover();
    await expect(page.getByRole("tooltip")).toContainText("Enter");
    await input.press("Enter");
    await expect(card.locator("form")).toHaveCount(0);
    await expect(panel.locator(".mu-terminal-attention")).toHaveCount(0);
    await page.setViewportSize({ width: 540, height: 850 });
    expect(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
});

test("standalone terminal keeps compact input and tooltip inside a ShadowRoot", async ({
  page,
}) => {
  await page.goto("/#/components/tools/terminal_execute");
  const uiPath = resolve(
    import.meta.dirname,
    "../../modera-ui/dist",
  ).replaceAll("\\", "/");
  await page.addScriptTag({
    type: "module",
    content: `
    import React from '/node_modules/.vite/deps/react.js';
    import ReactDOMClient from '/node_modules/.vite/deps/react-dom_client.js';
    import { AgentTerminal } from '/@fs/${uiPath}/agent-terminal.js';
    import { UiProvider } from '/@fs/${uiPath}/provider.js';
    const host = document.createElement('div'); host.id = 'terminal-shadow';
    host.style.cssText = 'position:fixed;inset:20px auto auto 20px;width:480px;z-index:10000';
    document.body.append(host);
    const shadow = host.attachShadow({mode:'open'});
    const css = document.createElement('link'); css.rel='stylesheet'; css.href='/@fs/${uiPath}/styles.css?direct'; shadow.append(css);
    const mount = document.createElement('div'); shadow.append(mount);
    const overlay = document.createElement('div'); shadow.append(overlay);
    ReactDOMClient.createRoot(mount).render(React.createElement(UiProvider, {theme:'dark',density:'compact',portalContainer:overlay},
      React.createElement(AgentTerminal, { data:{command:'echo ready',status:'running',inputReady:true,canStop:true},onAction:async()=>true })));
  `,
  });
  const host = page.locator("#terminal-shadow");
  const input = host.getByRole("textbox", { name: "终端输入", exact: true });
  await expect(input).toBeVisible();
  await input.fill("hello");
  expect(
    (await host.locator("form").boundingBox())!.height,
  ).toBeLessThanOrEqual(36);
  expect(await input.evaluate((el) => getComputedStyle(el).boxShadow)).toBe(
    "none",
  );
  await host.getByRole("button", { name: "发送", exact: true }).hover();
  await expect(host.getByRole("tooltip")).toContainText("Enter");
  await host.screenshot({
    path: "test-results/terminal-compact/shadow-dark.png",
  });
});
