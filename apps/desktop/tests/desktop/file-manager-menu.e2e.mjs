import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const plugin = resolve("../../plugins/file-manager");
const result = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
    import React, {useState} from "react";
    import {createRoot} from "react-dom/client";
    import {Menu} from "@yomni/ui";
    import {FileActionsMenu} from ${JSON.stringify(plugin + "/ui/FileActionsMenu.tsx")};
    function App() {
      const [anchor,setAnchor] = useState(null);
      window.actions ??=[];
      return <div className="yomni-scope">
        <Menu className="sidebar-menu" label="Sidebar actions" items={[{label:"重命名"}]}><span>Sidebar</span></Menu>
        <button id="file-more" onClick={e=>setAnchor(e.currentTarget)} onContextMenu={e=>{e.preventDefault();setAnchor({x:e.clientX,y:e.clientY})}}>File actions</button>
        {anchor && <FileActionsMenu anchor={anchor} zh hasEntry onClose={()=>setAnchor(null)}
          onCreate={kind=>window.actions.push(kind)} onRename={()=>window.actions.push("rename")}
          onDelete={()=>window.actions.push("delete")} onRefresh={()=>window.actions.push("refresh")}/>}
      </div>;
    }
    createRoot(document.getElementById("root")).render(<App/>);
  `,
  },
  bundle: true,
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  write: false,
  jsx: "automatic",
});
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.route("http://menu.test/**", (route) =>
    route.fulfill({ body: '<div id="root"></div>' }),
  );
  await page.goto("http://menu.test/");
  await page.addStyleTag({
    content: await readFile(
      resolve("../../packages/ui/dist/styles.css"),
      "utf8",
    ),
  });
  await page.addStyleTag({
    content: await readFile(plugin + "/ui/style.css", "utf8"),
  });
  await page.addStyleTag({
    content:
      ":root{--yomni-page:#fff;--yomni-line:#ddd;--yomni-soft:#f4f4f4;--yomni-ink:#222;--yomni-muted:#777} .sidebar-menu{width:200px;height:40px} #file-more{position:absolute;right:20px;top:80px}",
  });
  await page.addScriptTag({ content: result.outputFiles[0].text });
  const appearance = async () =>
    page
      .locator(".yomni-menu-popover")
      .last()
      .evaluate((el) => {
        const style = getComputedStyle(el),
          item = getComputedStyle(el.querySelector(".yomni-menu-item"));
        return {
          radius: style.borderRadius,
          shadow: style.boxShadow,
          font: item.fontSize,
          height: item.minHeight,
        };
      });
  await page.getByRole("button", { name: "Sidebar actions" }).click();
  const sidebar = await appearance();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.locator("#file-more").click();
  await expect(page.getByRole("menu", { name: "文件操作" })).toBeVisible();
  await expect(page.locator(".yomni-menu-popover").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  expect(await appearance()).toEqual(sidebar);
  await mkdir("artifacts/desktop/file-manager-menu", { recursive: true });
  await page.screenshot({
    path: "artifacts/desktop/file-manager-menu/dropdown.png",
  });
  await page.getByRole("menuitem", { name: "新建文件", exact: true }).click();
  expect(await page.evaluate(() => window.actions)).toEqual(["file"]);
  await page.locator("#file-more").click({ button: "right" });
  await expect(page.locator(".yomni-menu-context")).toBeVisible();
  expect((await appearance()).radius).toBe("7px");
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  expect(await page.evaluate(() => window.actions)).toEqual(["file", "delete"]);
  await page.locator("#file-more").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  console.log(
    "PASS: sidebar/file menu styles match; dropdown/context origins, actions, Escape",
  );
  const actual = await browser.newPage({
    viewport: { width: 800, height: 600 },
  });
  actual.on("pageerror", (error) =>
    console.error("Actual plugin:", error.message),
  );
  await actual.route("http://actual-menu.test/**", async (route) => {
    const name =
      new URL(route.request().url()).pathname.slice(1) || "index.html";
    await route.fulfill({
      body: await readFile(plugin + "/dist/ui/" + name),
      contentType: name.endsWith(".js")
        ? "text/javascript"
        : name.endsWith(".css")
          ? "text/css"
          : "text/html",
    });
  });
  await actual.addInitScript(() => {
    window.yomniPlugin = {
      context: {
        get: async () => ({
          active: true,
          revision: 0,
          project: { id: "fixture" },
          session: null,
          workspace: { path: "fixture" },
        }),
        subscribe: () => () => {},
        retain: async () => {},
      },
      command: { execute: async () => ({ root: "fixture" }) },
      ui: { slots: { items: async () => [], execute: async () => null } },
      snapshot: async () => ({
        locale: "zh-CN",
        view: {
          data: {
            rootName: "fixture",
            canOpenExternally: false,
            resourceFile: {
              type: "file",
              path: "a.txt",
              content: "fixture",
              version: "1",
              size: 7,
            },
            rootEntries: [{ name: "a.txt", path: "a.txt", kind: "file" }],
          },
        },
      }),
      onChanged: () => () => {},
      onThemeChanged: () => () => {},
      action: async () => ({}),
    };
  });
  await actual.goto("http://actual-menu.test/index.html");
  await actual.locator(".tree-row").first().hover();
  await actual.locator(".tree-row .yomni-menu-trigger").first().click();
  await expect(actual.getByRole("menu", { name: /文件操作/ })).toBeVisible();
  await actual.keyboard.press("Escape");
  await actual.locator(".open-trigger").click();
  await expect(
    actual.getByRole("menuitem", { name: "默认应用", exact: true }),
  ).toHaveCount(0);
  await expect(
    actual.getByRole("menuitem", { name: "打开所在文件夹", exact: true }),
  ).toHaveCount(0);
  await expect(
    actual.getByRole("menuitem", { name: "复制路径", exact: true }),
  ).toBeVisible();
  console.log(
    "PASS: actual file menu opens; remote unsupported actions hidden",
  );
} finally {
  await browser.close();
}
