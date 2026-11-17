import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const site = resolve(import.meta.dirname, "..");
const result = buildSync({
  stdin: {
    resolveDir: site,
    loader: "tsx",
    contents: `
      import React, {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {Button, Combobox, Dialog, Menu, MultiSelect, Select, UiProvider} from "@yomni/ui";
      import "@yomni/ui/styles.css";
      const source=document.querySelector("#source").attachShadow({mode:"open"});
      const overlay=document.querySelector("#overlay").attachShadow({mode:"open"});
      for(const root of [source,overlay]){const style=document.createElement("style");style.textContent=window.fixtureCss;root.append(style);}
      const mount=document.createElement("div");source.append(mount);
      const portal=document.createElement("div");overlay.append(portal);
      const options=[{value:"default",label:"Default agent"},{value:"reviewer",label:"Code reviewer"}];
      function App(){
        const [theme,setTheme]=useState("light");
        const [agent,setAgent]=useState("default");
        const [participants,setParticipants]=useState([]);
        const [context,setContext]=useState("handoff");
        const [action,setAction]=useState("");
        const [open,setOpen]=useState(false);
        return <UiProvider theme={theme} locale="en" density="compact" portalContainer={portal}>
          <Button onClick={()=>setTheme(theme==="light"?"dark":"light")}>Toggle theme</Button>
          <Combobox label="Agent" value={agent} onValueChange={setAgent} options={options}/>
          <MultiSelect label="Participants" value={participants} onValueChange={setParticipants} options={options}/>
          <Select label="Context" value={context} onValueChange={setContext} options={[{value:"handoff",label:"Pass results"},{value:"shared",label:"Shared conversation"}]}/>
          <Menu label="More actions" triggerContent="Menu" items={[{label:"Refresh records",onSelect:()=>setAction("refreshed")}]}/>
          <Button onClick={()=>setOpen(true)}>Open dialog</Button>
          <Dialog open={open} onOpenChange={setOpen} title="Confirm action" description="Review before continuing." footer={<Button onClick={()=>{setAction("confirmed");setOpen(false);}}>Confirm</Button>}><p>Dialog content</p></Dialog>
          <output aria-label="Agent selection">{agent}</output>
          <output aria-label="Participants selection">{participants.join(",")}</output>
          <output aria-label="Context selection">{context}</output>
          <output aria-label="Last action">{action}</output>
        </UiProvider>;
      }
      createRoot(mount).render(<App/>);
    `,
  },
  bundle: true,
  format: "iife",
  jsx: "automatic",
  write: false,
  outfile: "external-portal-fixture.js",
  alias: {
    react: dirname(require.resolve("react/package.json")),
    "react-dom": dirname(require.resolve("react-dom/package.json")),
  },
  loader: {
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
    ".svg": "dataurl",
  },
});
const script = result.outputFiles.find((file) =>
  file.path.endsWith(".js"),
)!.text;
const css = result.outputFiles.find((file) => file.path.endsWith(".css"))!.text;

test.beforeEach(async ({ page }) => {
  await page.route("**/external-portal-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<html><body style="margin:24px"><div id="source" style="width:340px;height:700px;overflow:hidden"></div><div id="overlay" style="position:fixed;inset:0;pointer-events:none;z-index:9999"></div><script>window.fixtureCss=${JSON.stringify(css)};</script><script>${script}</script></body></html>`,
    }),
  );
  await page.goto("/external-portal-fixture");
});

test("choice pickers accept pointer and keyboard input through an external transparent overlay", async ({
  page,
}) => {
  const backgrounds: string[] = [];
  for (const theme of ["light", "dark"]) {
    if (theme === "dark")
      await page
        .getByRole("button", { name: "Toggle theme", exact: true })
        .click();
    const input = page.getByRole("combobox", { name: "Agent", exact: true });
    await input.click();
    const content = page.locator(".yomni-choice-content");
    await expect(content).toBeVisible();
    expect(
      await content.evaluate(
        (node) =>
          node.getRootNode() === document.querySelector("#overlay")!.shadowRoot,
      ),
    ).toBe(true);
    expect(
      await content.evaluate((node) => getComputedStyle(node).pointerEvents),
    ).toBe("auto");
    backgrounds.push(
      await content.evaluate((node) => getComputedStyle(node).backgroundColor),
    );
    const selected = page.getByRole("option", {
      name: "Default agent",
      exact: true,
    });
    expect(
      await selected.evaluate((node) => getComputedStyle(node).color),
    ).toBe(await content.evaluate((node) => getComputedStyle(node).color));
    await page
      .getByRole("option", { name: "Code reviewer", exact: true })
      .click();
    await expect(
      page.getByRole("status", { name: "Agent selection", exact: true }),
    ).toHaveText("reviewer");
    await input.click();
    await input.press("ArrowDown");
    await input.press("Escape");
    await expect(content).toHaveCount(0);
    await input.click();
    await input.fill("Default");
    await input.press("Enter");
    await expect(
      page.getByRole("status", { name: "Agent selection", exact: true }),
    ).toHaveText("default");
    await page
      .getByRole("combobox", { name: "Participants", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Code reviewer", exact: true })
      .click();
    await expect(
      page.getByRole("status", { name: "Participants selection", exact: true }),
    ).toHaveText("reviewer");
    await page.keyboard.press("Escape");
    if (theme === "light") {
      await page
        .getByRole("combobox", { name: "Participants", exact: true })
        .click();
      await page
        .getByRole("option", { name: "Code reviewer", exact: true })
        .click();
      await page.keyboard.press("Escape");
    }
  }
  expect(backgrounds[0]).not.toBe(backgrounds[1]);
});

test("select, menu and dialog retain pointer interaction in an external overlay", async ({
  page,
}) => {
  await page.getByRole("combobox", { name: "Context", exact: true }).click();
  await page
    .getByRole("option", { name: "Shared conversation", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Context selection", exact: true }),
  ).toHaveText("shared");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Refresh records", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Last action", exact: true }),
  ).toHaveText("refreshed");
  await page.getByRole("button", { name: "Open dialog", exact: true }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "Last action", exact: true }),
  ).toHaveText("confirmed");
});
