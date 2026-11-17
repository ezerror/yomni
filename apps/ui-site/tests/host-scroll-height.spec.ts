import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test("host message viewport height stays bounded when a side panel narrows the column", async ({ page }) => {
  const root = "../../../plugins/workbench/src/frontend/";
  const css = ["styles.css", "features/settings/settings.css", "features/chat/conversation-stage.css"]
    .map(file => readFileSync(new URL(root + file, import.meta.url), "utf8").replace(/@import[^;]+;/g, "")).join("\n");
  await page.setContent(`<style>${css}
    .host{display:flex;width:1200px;height:700px}.content-slot{flex:1}.right{width:300px;flex:none}
    .yomni-message-scroller{height:100%;min-height:0;position:relative}.yomni-message-scroller-viewport{height:100%;overflow:auto}
    .composer-with-accessory{height:120px}.topbar{height:52px}.messages p{margin:10px;line-height:24px}
    </style><div class="host"><div class="content-slot"><section class="workspace"><header class="topbar"></header><div class="conversation-scroller yomni-message-scroller"><div class="messages yomni-message-scroller-viewport">${Array.from({length:80}, () => `<p>${"长文本会随着宽度变化而重新换行。".repeat(20)}</p>`).join("")}</div></div><footer class="composer-with-accessory"></footer></section></div><aside class="right"></aside></div>`);
  const viewport = page.locator(".yomni-message-scroller-viewport");
  const initial = await viewport.boundingBox();
  expect(initial!.height).toBeLessThan(700);
  for (const width of [500, 700, 300]) {
    await page.locator(".right").evaluate((el, value) => { (el as HTMLElement).style.width = `${value}px`; }, width);
    const box = await viewport.boundingBox();
    expect(box!.y).toBe(initial!.y);
    expect(box!.height).toBeCloseTo(initial!.height, 0);
    expect(await viewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  }
});
