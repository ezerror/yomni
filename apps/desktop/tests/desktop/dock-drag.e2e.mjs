import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

// Exercise the real workspace component with lightweight panel content.
const bundle = await build({
  stdin: {
    contents: `import React from "react";
      import { createRoot } from "react-dom/client";
      import { DockWorkspaceView } from "./../../plugins/workbench/src/frontend/features/panels/DockWorkspaceView";
      import {PanelFixture} from "./PanelProvider";
      createRoot(document.getElementById("root")).render(<PanelFixture><DockWorkspaceView><div>Main content</div></DockWorkspaceView></PanelFixture>);`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  plugins: [
    {
      name: "panel-fixture",
      setup(builder) {
        builder.onResolve(
          {
            filter:
              /^(\.\/PanelProvider|\.\/DockTreeView|\.\/PersistentTabContent|\.\/use-bottom-panel-toggle|@yomni\/ui|react-i18next)$/,
          },
          ({ path }) => ({ path, namespace: "fixture" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => {
          const contents =
            path === "./PanelProvider"
              ? `import {useState,createContext,useContext} from "react";
              const Context=createContext();
              export function PanelFixture({children}) {
                const [layout,setLayout]=useState({rightRatio:.4,visible:{right:true,bottom:false},regions:{right:{kind:"pane",id:"r"},bottom:null},paneTabs:{r:["a"]}});
                window.showPanel=()=>setLayout(value=>({...value,visible:{...value.visible,right:true}}));
                const panels={tabs:[],retained:[],workspaceKey:"preview",layout,geometry:patch=>setLayout(value=>({...value,...patch})),toggleRegion:region=>setLayout(value=>({...value,visible:{...value.visible,[region]:!value.visible[region]}}))};
                return <Context.Provider value={panels}>{children}</Context.Provider>;
              }
              export function usePanels(){return useContext(Context);}`
              : path === "./DockTreeView"
                ? `import {usePanels} from "./PanelProvider"; export function DockTreeView() {const panels=usePanels();return <button onClick={()=>panels.geometry({expandedRegion:null})}>Expand or restore</button>;}`
                : path === "./use-bottom-panel-toggle"
                  ? `export function useBottomPanelToggle(){}`
                  : path === "./PersistentTabContent"
                    ? `export function PersistentTabContent() { return null; }`
                    : path === "react-i18next"
                      ? `export function useTranslation() { return { i18n: { language: "en" } }; }`
                      : `export function PanelResizeHandle(props) { return <div {...props} />; }`;
          return { contents, loader: "tsx", resolveDir: process.cwd() };
        });
        builder.onLoad({ filter: /\.css$/ }, () => ({
          contents: "",
          loader: "js",
        }));
      },
    },
  ],
});
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
  });
  // LocalStorage needs a non-opaque origin even though no server is required.
  await page.route("http://dock.test/**", (route) =>
    route.fulfill({ body: '<div id="root"></div>' }),
  );
  await page.goto("http://dock.test/");
  await page.addStyleTag({
    content: `body { margin:0 } #root { width:1200px; height:800px }
    ${await readFile(resolve("../../plugins/workbench/src/frontend/features/panels/panels.css"), "utf8")}`,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const panel = page.locator(".panel-region-right");
  const handle = page.getByRole("separator", { name: "Resize panel" });
  const width = async () => (await panel.boundingBox()).width;
  const start = async () => {
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + 4, 200);
    await page.mouse.down();
  };
  await expect.poll(width).toBeGreaterThan(400);
  expect(
    await panel.evaluate((el) => getComputedStyle(el).borderLeftWidth),
  ).toBe("0px");
  await handle.hover();
  expect(
    await handle.evaluate((el) => getComputedStyle(el, "::before").opacity),
  ).toBe("1");
  await start();
  await page.mouse.move(960, 200);
  await expect.poll(width).toBeGreaterThanOrEqual(325);
  await expect.poll(width).toBeLessThan(326);
  await page.mouse.move(1150, 200);
  await expect.poll(width).toBeLessThan(1);
  await page.mouse.move(600, 200);
  await expect.poll(width).toBeGreaterThan(550);
  await page.mouse.up();
  await start();
  await page.mouse.move(450, 200);
  await expect.poll(width).toBeGreaterThan(711);
  await expect.poll(width).toBeLessThan(713);
  await expect
    .poll(
      async () => (await page.locator(".panel-primary").boundingBox()).width,
    )
    .toBeGreaterThan(479);
  await page.mouse.move(300, 200);
  await expect.poll(width).toBeLessThan(713);
  await page.mouse.move(50, 200);
  await expect.poll(width).toBeGreaterThan(1180);
  await page.mouse.up();
  await expect(handle).toBeHidden();
  await expect(page.locator(".panel-primary")).toBeHidden();
  await expect.poll(width).toBe(1200);
  await page.getByRole("button", { name: "Expand or restore" }).click();
  await expect(handle).toBeVisible();
  await expect(page.locator(".panel-primary")).toBeVisible();
  await expect.poll(width).toBe(600);
  await start();
  await page.mouse.move(700, 200);
  await expect.poll(width).toBeLessThan(550);
  await page.mouse.up();
  await start();
  await page.mouse.move(1150, 200);
  await expect.poll(width).toBeLessThan(1);
  await page.mouse.up();
  await page.evaluate(() => window.showPanel());
  await expect.poll(width).toBeGreaterThan(400);
  await expect.poll(width).toBeLessThan(550);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await panel.evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe("0s");
  await mkdir("artifacts/desktop/dock-drag", { recursive: true });
  await page.screenshot({ path: "artifacts/desktop/dock-drag/restored.png" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addStyleTag({
    content: await readFile(
      resolve("../../plugins/workbench/src/frontend/app/appearance.css"),
      "utf8",
    ),
  });
  await page.evaluate(() => {
    const fixture = document.createElement("div");
    fixture.className = "desktop-appearance";
    fixture.innerHTML =
      '<div class="shell yomni-chat-app" style="--yomni-chat-sidebar-width:256px"><div class="yomni-chat-app-sidebar" style="width:var(--yomni-chat-sidebar-width)">Sidebar</div></div>';
    document.body.append(fixture);
  });
  const sidebar = page.locator(".yomni-chat-app-sidebar");
  const sidebarWidth = async () => (await sidebar.boundingBox()).width;
  await expect.poll(sidebarWidth).toBeGreaterThan(250);
  expect(
    await sidebar.evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe("0.5s");
  await sidebar.evaluate((el) =>
    el.parentElement.classList.add("sidebar-collapsed"),
  );
  // Inline width would override the host selector, so use the shared stylesheet's width rule.
  await page.addStyleTag({
    content: ".yomni-chat-app-sidebar { width:var(--yomni-chat-sidebar-width) }",
  });
  await sidebar.evaluate((el) => el.style.removeProperty("width"));
  await expect.poll(sidebarWidth).toBeLessThan(1);
  await sidebar.evaluate((el) =>
    el.parentElement.classList.remove("sidebar-collapsed"),
  );
  await expect.poll(sidebarWidth).toBeGreaterThan(250);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await sidebar.evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe("0s");
  console.log(
    "PASS: live shrink, hide/reverse before release, full-width expansion without separator, restore/drag, reopen, sidebar width transition, reduced motion",
  );
} finally {
  await browser.close();
}
