import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";

const site = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const result = buildSync({
  stdin: {
    resolveDir: site,
    loader: "tsx",
    contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Dialog, UiProvider} from '@anypal/ui';

      function App() {
        const [open, setOpen] = useState('');
        return <UiProvider>
          <button onClick={() => setOpen('standard')}>Open standard</button>
          <button onClick={() => setOpen('form')}>Open form</button>
          <Dialog open={open === 'standard'} onOpenChange={() => setOpen('')} title="Standard dialog" description="Choose an action" footer={<button onClick={() => setOpen('')}>Cancel</button>}>
            <p>Dialog content</p>
          </Dialog>
          <Dialog open={open === 'form'} onOpenChange={() => setOpen('')} title="Form dialog">
            <input aria-label="Name" autoFocus />
          </Dialog>
        </UiProvider>;
      }
      createRoot(document.getElementById('app')).render(<App />);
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
});
const script = result.outputFiles[0]!.text;

test.beforeEach(async ({ page }) => {
  await page.route("**/dialog-focus-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<html><body><div id="app"></div><script>${script}</script></body></html>`,
    }),
  );
  await page.goto("/dialog-focus-fixture");
});

test("dialog opens on its content without opening the close tooltip", async ({ page }) => {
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
});
