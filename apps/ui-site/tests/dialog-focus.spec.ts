import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const site = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const result = await build({
  stdin: {
    resolveDir: site,
    loader: "tsx",
    contents: `
      import React, {useRef, useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Dialog} from '../../packages/ui/src/dialog';
      import {Menu} from '../../packages/ui/src/menu';
      import {UiProvider} from '../../packages/ui/src/provider';
      import {Select} from '../../packages/ui/src/primitives';

      function App() {
        const [open, setOpen] = useState('');
        const [child, setChild] = useState(false);
        const [removed, setRemoved] = useState(false);
        const actions = useRef(null);
        return <UiProvider>
          <button onClick={() => setOpen('standard')}>Open standard</button>
          <button onClick={() => setOpen('form')}>Open form</button>
          <button onClick={() => setOpen('conditional')}>Open conditional</button>
          <button onClick={() => setOpen('nested')}>Open nested</button>
          <Menu label="Item actions" triggerRef={actions} items={[{label:'Rename item',onSelect:()=>setOpen('rename')}]}/>
          {!removed && <button onClick={() => {setOpen('removed');setRemoved(true)}}>Open removed</button>}
          <Dialog open={open === 'standard'} onOpenChange={() => setOpen('')} title="Standard dialog" description="Choose an action" footer={<button onClick={() => setOpen('')}>Cancel</button>}>
            <p>Dialog content</p>
            <Select label="Service" value="one" options={[{value:'one',label:'First service'},{value:'two',label:'Second service'}]} onValueChange={()=>{}}/>
          </Dialog>
          <Dialog open={open === 'form'} onOpenChange={() => setOpen('')} title="Form dialog">
            <input aria-label="Name" autoFocus />
          </Dialog>
          {open === 'conditional' && <Dialog open onOpenChange={() => setOpen('')} title="Conditional dialog"><p>Conditional content</p></Dialog>}
          {open === 'rename' && <Dialog open onOpenChange={() => setOpen('')} returnFocusRef={actions} title="Rename item"><input aria-label="Item name" autoFocus /></Dialog>}
          {open === 'removed' && <Dialog open onOpenChange={() => setOpen('')} title="Removed trigger"><p>Removed trigger content</p></Dialog>}
          <Dialog open={open === 'nested'} onOpenChange={() => setOpen('')} title="Parent dialog">
            <button onClick={() => setChild(true)}>Open child</button>
            {child && <Dialog open onOpenChange={() => setChild(false)} title="Child dialog"><p>Child content</p></Dialog>}
          </Dialog>
        </UiProvider>;
      }
      const host=document.getElementById('app');
      const container=new URLSearchParams(location.search).has('shadow')?host.attachShadow({mode:'open'}):host;
      const node=document.createElement('div');container.append(node);
      createRoot(node).render(<React.StrictMode><App /></React.StrictMode>);
    `,
  },
  bundle: true,
  format: "iife",
  jsx: "automatic",
  write: false,
  outfile: "fixture.js",
  alias: {
    react: dirname(require.resolve("react/package.json")),
    "react-dom": dirname(require.resolve("react-dom/package.json")),
  },
  plugins:
    process.env.UI_DIALOG_BASELINE === "1"
      ? [
          {
            name: "baseline-dialog",
            setup(builder) {
              builder.onLoad(
                { filter: /[\\/]packages[\\/]ui[\\/]src[\\/]dialog\.tsx$/ },
                ({ path }) => ({
                  contents: execFileSync(
                    "git",
                    ["show", "HEAD:packages/ui/src/dialog.tsx"],
                    { cwd: site, encoding: "utf8", windowsHide: true },
                  ),
                  loader: "tsx",
                  resolveDir: dirname(path),
                }),
              );
            },
          },
        ]
      : [],
});
const script = result.outputFiles[0]!.text;

test.beforeEach(async ({ page }) => {
  await page.route(/\/dialog-focus-fixture(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<html><body><div id="app"></div><script>${script}</script></body></html>`,
    }),
  );
  await page.goto("/dialog-focus-fixture");
});

test("dialog opens on its content without opening the close tooltip", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Open standard" }).click();
  const dialog = page.getByRole("dialog", { name: "Standard dialog" });
  await expect(dialog).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "关闭" })).toBeFocused();
});

test("dialog preserves an explicitly focused input", async ({ page }) => {
  await page.getByRole("button", { name: "Open form" }).click();
  await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Open form", exact: true }),
  ).toBeFocused();
});

test("closing a menu-opened dialog returns focus to the menu trigger", async ({
  page,
}) => {
  const trigger = page.getByRole("button", { name: "Item actions", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const item = page.getByRole("menuitem", { name: "Rename item", exact: true });
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  const field = page.getByRole("textbox", { name: "Item name", exact: true });
  await expect(field).toBeFocused();
  await expect(item).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

for (const query of ["", "?shadow=1"]) {
  for (const mode of ["standard", "conditional"] as const) {
    test(`${mode} dialog restores its connected opener (${query || "document"})`, async ({
      page,
    }) => {
      await page.goto(`/dialog-focus-fixture${query}`);
      const trigger = page.getByRole("button", {
        name: `Open ${mode}`,
        exact: true,
      });
      for (let index = 0; index < 2; index++) {
        await trigger.click();
        await expect(page.getByRole("dialog")).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
    });
  }
  test(`nested dialogs restore the parent control then the outer opener (${query || "document"})`, async ({
    page,
  }) => {
    await page.goto(`/dialog-focus-fixture${query}`);
    const outer = page.getByRole("button", {
      name: "Open nested",
      exact: true,
    });
    await outer.click();
    const child = page.getByRole("button", { name: "Open child", exact: true });
    await child.click();
    await expect(
      page.getByRole("dialog", { name: "Child dialog", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Child dialog", exact: true }),
    ).toHaveCount(0);
    await expect(child).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(outer).toBeFocused();
  });
}

test("Select owns the first Escape and Dialog returns focus on the second", async ({
  page,
}) => {
  const trigger = page.getByRole("button", {
    name: "Open standard",
    exact: true,
  });
  await trigger.click();
  const select = page.getByRole("combobox", { name: "Service", exact: true });
  await select.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(select).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("closing after the invoking control is removed does not focus a detached node or throw", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("button", { name: "Open removed", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Removed trigger", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Open removed", exact: true }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.isConnected)).toBe(
    true,
  );
  expect(errors).toEqual([]);
});
