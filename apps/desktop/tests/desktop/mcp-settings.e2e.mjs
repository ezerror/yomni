import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { UiProvider } from "@yomni/ui";
import { en } from "./src/renderer/src/i18n/locales/en";
import { McpDetail } from "./src/renderer/src/features/settings/plugins/McpDetail";
import "@yomni/ui/styles.css";
import "./src/renderer/src/features/settings/settings.css";
import "./src/renderer/src/features/settings/plugins/plugins.css";
await i18n.use(initReactI18next).init({ lng: "en", resources: { en: { core: en } }, defaultNS: "core" });
window.saved = []; window.imported = []; window.authCalls = [];
window.pal = { mcp: {
  login: async id => { window.authCalls.push("login"); await new Promise(resolve => { window.finishLogin = resolve; }); },
  cancelLogin: async id => { window.authCalls.push("cancel"); window.finishLogin(); },
  logout: async id => { window.authCalls.push("logout"); },
  save: async value => window.saved.push(value),
  importConfigs: async source => { JSON.parse(source); window.imported.push(source); },
}, tools: { settings: async () => ({ tools: [] }) } };
function App() {
  const [theme, setTheme] = useState("light");
  const [item, setItem] = useState(undefined);
  window.setItem = setItem;
  window.changeTheme = setTheme;
  return <UiProvider theme={theme} locale="en" density="compact" className="desktop-settings-ui"><div className="extension-manager" style={{background: "var(--mu-page)", color: "var(--mu-ink)"}}><McpDetail key={item?.id ?? "new"} item={item} scope={{projectId: null}} busy={false} onBack={() => {}} perform={async action => action()} /></div></UiProvider>;
}
createRoot(document.getElementById("root")).render(<App />);
`,
  },
  bundle: true,
  format: "esm",
  write: false,
  outdir: "mcp-settings-test",
  jsx: "automatic",
  loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".png": "dataurl" },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
});
const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"));
const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"));
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/"
      ? "text/html"
      : req.url === "/app.css"
        ? "text/css"
        : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>body{margin:0}#root{max-width:760px;margin:auto}.extension-detail{padding:24px}</style><div id="root"></div><script type="module" src="/app.js"></script>'
      : req.url === "/app.css"
        ? css.contents
        : js.contents,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...((process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER)
      ? {
          executablePath:
            process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER,
        }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1000, height: 1100 },
  });
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(page.getByLabel("URL", { exact: true })).toBeVisible();
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: "stdio", exact: true }).click();
  await expect(page.getByLabel("Command", { exact: true })).toBeVisible();
  await expect(page.getByLabel("URL", { exact: true })).toHaveCount(0);
  await page.getByLabel("Server name", { exact: true }).fill("Local server");
  await page.getByLabel("Command", { exact: true }).fill("node");
  await page
    .getByLabel("Arguments (JSON array)", { exact: true })
    .fill('["server.js"]');
  await page
    .getByRole("button", { name: "Save configuration", exact: true })
    .click();
  expect(await page.evaluate(() => window.saved[0])).toMatchObject({
    name: "Local server",
    transport: "stdio",
    command: "node",
    args: ["server.js"],
  });
  const output = resolve("../../output/mcp-settings");
  await mkdir(output, { recursive: true });
  await page.screenshot({
    path: resolve(output, "stdio-light.png"),
    fullPage: true,
  });
  await page.evaluate(() => window.changeTheme("dark"));
  await expect(page.locator('[data-theme="dark"]').first()).toBeVisible();
  await page.getByRole("button", { name: "Import JSON", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Close", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.locator("textarea")).toBeFocused();
  await dialog
    .getByLabel("JSON", { exact: true })
    .fill('{"mcpServers":{"demo":{"command":"node"}}}');
  await page.screenshot({
    path: resolve(output, "import-dark.png"),
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Import JSON", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.imported.length)).toBe(1);
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: "SSE", exact: true }).click();
  await page
    .getByLabel("URL", { exact: true })
    .fill("https://example.test/events");
  await page.getByRole("switch", { name: "OAuth", exact: true }).click();
  await page
    .getByLabel("OAuth client ID (optional)", { exact: true })
    .fill("public-client");
  await page
    .getByRole("button", { name: "Save configuration", exact: true })
    .click();
  expect(await page.evaluate(() => window.saved.at(-1))).toMatchObject({
    transport: "sse",
    oauth: { clientId: "public-client" },
  });
  await page.screenshot({
    path: resolve(output, "oauth-sse-dark.png"),
    fullPage: true,
  });
  await page.evaluate(() =>
    window.setItem({
      id: "auth",
      name: "Authorized server",
      url: "https://example.test/mcp",
      oauth: {},
      state: "disconnected",
      tools: [],
      authState: "signed-in",
    }),
  );
  await page
    .getByRole("button", { name: "Sign in again", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Cancel sign-in", exact: true })
    .click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  expect(await page.evaluate(() => window.authCalls)).toEqual([
    "login",
    "cancel",
    "logout",
  ]);
  expect(errors).toEqual([]);
  console.log(
    "PASS: MCP transport switch, save payload, dark theme portal, keyboard focus, JSON import, SSE/OAuth save and login/cancel/logout",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
