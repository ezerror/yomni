import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";

const artifacts = resolve("artifacts/desktop/public-dialog");
await mkdir(artifacts, { recursive: true });
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Dialog} from '../../packages/ui/src/dialog';
import {Button} from '../../packages/ui/src/primitives';
import {UiProvider} from '../../packages/ui/src/provider';
import '../../packages/ui/dist/styles.css';
import {mountPublicInteractions} from './../../packages/plugin-sdk/src/public-interaction-view';
import {publicDialogStyles} from '../../packages/ui/src/public-dialog-styles';
window.mountDom=(shadow=false)=>{
 const container=shadow?document.body.appendChild(document.createElement('div')).attachShadow({mode:'open'}):document.body;
 return mountPublicInteractions({list:async()=>[{id:'approval',kind:'approval',title:'对话请求打开文件',description:'使用：File Manager · 文件管理器',text:'文件：markdown-guide.md\\n\\n始终允许仅适用于当前项目、此来源和此提供者。',choices:[{id:'deny',title:'拒绝'},{id:'once',title:'允许一次'},{id:'always',title:'始终允许'}]}],respond:async(id,value)=>{window.result=value},action:async()=>{},onChanged:()=>()=>{}},container,{dialogStyles:publicDialogStyles});
};
const root=createRoot(document.getElementById('root'));
window.mountReact=(theme)=>root.render(React.createElement(UiProvider,{theme,density:'compact'},React.createElement(Dialog,{open:true,onOpenChange:()=>{},title:'允许访问文件？',description:'文件管理器请求访问',footer:React.createElement(React.Fragment,null,React.createElement(Button,{variant:'quiet'},'取消'),React.createElement(Button,{variant:'primary'},'允许'))},React.createElement('p',null,'读取和写入工作区中的文件。'))));
`,
  },
  bundle: true,
  format: "iife",
  write: false,
  outfile: "preview.js",
  loader: { ".ttf": "dataurl", ".woff2": "dataurl" },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  define: { "process.env.NODE_ENV": '"development"' },
});
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 740, height: 380 } });
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({
    content: bundle.outputFiles.find((f) => f.path.endsWith(".css")).text,
  });
  await page.addScriptTag({
    content: bundle.outputFiles.find((f) => f.path.endsWith(".js")).text,
  });
  for (const shadow of [false, true]) {
    await page.evaluate((s) => {
      window.dispose = window.mountDom(s);
    }, shadow);
    await expect(
      page.getByRole("button", { name: "拒绝", exact: true }),
    ).toBeFocused();
    for (const dark of [false, true]) {
      await page.evaluate((d) => {
        document.body.style.cssText = d
          ? "--text:#ededed;--bg:#191919;--border:#303030;color-scheme:dark;background:#101010"
          : "--text:#202124;--bg:#fff;--border:#e0e0e0;color-scheme:light;background:#f6f6f6";
      }, dark);
      await expect(
        page.getByText("使用：File Manager · 文件管理器", { exact: true }),
      ).toBeVisible();
      await expect(page.locator("dialog")).toHaveCSS("border-radius", "20px");
      await expect(page.getByRole("button", { name: "允许一次", exact: true })).toHaveCSS(
        "border-radius", "999px",
      );
      await page.screenshot({
        path: resolve(
          artifacts,
          `${shadow ? "shadow" : "host"}-${dark ? "dark" : "light"}.png`,
        ),
      });
    }
    await page.getByRole("button", { name: "允许一次", exact: true }).click();
    if ((await page.evaluate(() => window.result)) !== "once")
      throw Error("Wrong approval response");
    await page.keyboard.press("Escape");
    if ((await page.evaluate(() => window.result)) !== null)
      throw Error("Escape must cancel");
    await page.evaluate(() => window.dispose());
  }
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => window.mountReact(t), theme);
    await expect(
      page.getByRole("heading", { name: "允许访问文件？" }),
    ).toBeVisible();
    await expect(page.locator(".yomni-dialog-icon svg")).toHaveCSS(
      "width",
      "16px",
    );
    // React dialogs use the compact control token. Native public dialogs
    // have their own pill actions, checked above in both hosts.
    const [primaryBackground, radius] = await page
      .locator(".yomni-dialog")
      .evaluate((node) => {
        const probe = document.createElement("span");
        probe.style.background = "var(--yomni-ink)";
        probe.style.borderRadius = "var(--yomni-ui-radius, 8px)";
        node.append(probe);
        const style = getComputedStyle(probe);
        const value = [style.backgroundColor, style.borderRadius];
        probe.remove();
        return value;
      });
    const allow = page.getByRole("button", { name: "允许", exact: true });
    await expect(allow).toHaveCSS("border-radius", radius);
    await expect.poll(() =>
      allow.evaluate((node) => getComputedStyle(node, "::before").backgroundColor),
    ).toBe(primaryBackground);
    await page.screenshot({ path: resolve(artifacts, `react-${theme}.png`) });
  }
  console.log(
    "PASS: public DOM/ShadowRoot and React dialog themes, description, primary action, focus, response and Escape",
  );
} finally {
  await browser.close();
}
