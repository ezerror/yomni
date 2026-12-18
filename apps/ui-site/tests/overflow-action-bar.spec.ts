import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";

const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve(import.meta.dirname, ".."),
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { useState } from "react";
      import { UiProvider } from "../../packages/ui/src/provider";
      import { OverflowActionBar } from "../../packages/ui/src/overflow-action-bar";
      import "@yomni/ui/styles.css";
      import "../../packages/ui/src/chat.css";

      const labels = {more:"More",edit:"Edit",done:"Done",reset:"Reset",pinned:"Pinned",hidden:"Hidden",up:"Up",down:"Down",unnamed:"Action"};
      function Fixture() {
        const [loaded, setLoaded] = useState(false);
        const [size, setSize] = useState(28);
        const [theme, setTheme] = useState("light");
        const [active, setActive] = useState(true);
        const vertical = location.search === "?vertical";
        const items = [{id:"deferred",label:"Inspect",children: loaded
          ? <button style={{ boxSizing:"border-box",width:size,height:size,padding:0 }}>UI</button> : null}];
        return <UiProvider theme={theme} density="compact">
          <button onClick={()=>setLoaded(!loaded)}>Toggle</button>
          <button onClick={()=>setSize(size===28 ? 112 : 28)}>Resize</button>
          <button onClick={()=>setTheme(theme==="light"?"dark":"light")}>Theme</button>
          <button onClick={()=>setActive(!active)}>Mount</button>
          <div id="host" style={{width:200}}>
            {active && <OverflowActionBar items={items} labels={labels}
              orientation={vertical?"vertical":"horizontal"} preferenceKey="test.bar"
              widthBudget={vertical?undefined:100} />}
          </div>
        </UiProvider>;
      }
      const root=createRoot(document.getElementById("root"));
      flushSync(()=>root.render(<Fixture/>));
      // Initial measurements run in the layout effect's microtask, before paint.
      queueMicrotask(() => {
        document.body.dataset.firstSize=document.querySelector(".yomni-overflow-action-bar").style.getPropertyValue("--action-bar-size");
      });
    `,
  },
  bundle: true,
  format: "iife",
  jsx: "automatic",
  write: false,
  outfile: "fixture.js",
  loader: {
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
    ".svg": "dataurl",
  },
});

for (const vertical of [false, true]) {
  test(
    (vertical ? "sidebar" : "header and composer") +
      " responds to deferred plugin content without resize loops",
    async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/bar*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><div id="root"></div>',
        }),
      );
      await page.goto(vertical ? "/bar?vertical" : "/bar");
      await page.evaluate(() =>
        window.addEventListener("error", (event) => {
          document.body.dataset.browserErrors =
            (document.body.dataset.browserErrors ?? "") + event.message;
        }),
      );
      await page.addStyleTag({
        content: outputFiles.find((file) => file.path.endsWith(".css"))!.text,
      });
      await page.addScriptTag({
        content: outputFiles.find((file) => file.path.endsWith(".js"))!.text,
      });
      const bar = page.locator(".yomni-overflow-action-bar");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const expectSize = async (size: number) => {
        await expect
          .poll(() =>
            bar.evaluate(
              (el, vertical) => (vertical ? el.clientHeight : el.clientWidth),
              vertical,
            ),
          )
          .toBe(size);
      };
      await expect(page.locator("body")).toHaveAttribute(
        "data-first-size",
        "32px",
      );
      await expectSize(32);
      await button("Toggle").click();
      await expectSize(60);
      await expect(button("UI")).toBeVisible();
      await button("Resize").click();
      await expectSize(vertical ? 124 : 100);
      await expect(button("UI")).toHaveCount(0);
      await button("Theme").click();
      await button("More").press("Enter");
      await expect(
        page.getByRole("dialog").getByText("UI", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("dialog")).toBeFocused();
      await page.getByRole("dialog").getByText("UI", { exact: true }).hover();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await button("Resize").click();
      await expectSize(60);
      await button("Toggle").click();
      await expectSize(32);
      await button("Mount").click();
      await expect(bar).toHaveCount(0);
      await button("Toggle").click();
      await button("Mount").click();
      await expectSize(60);
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      expect(
        await page.locator("body").getAttribute("data-browser-errors"),
      ).toBeNull();
      expect(errors).toEqual([]);
    },
  );
}
