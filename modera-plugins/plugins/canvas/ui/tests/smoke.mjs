import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "../../../../../modera-app/node_modules/@playwright/test/index.mjs";

const root = fileURLToPath(new URL("../../dist/ui/", import.meta.url));
const artifacts = fileURLToPath(new URL(`../../../../artifacts/canvas-ui/${new Date().toISOString().replace(/[:.]/g, "-")}/`, import.meta.url));
await mkdir(artifacts, { recursive: true });
const source = { sessionId: "source", messages: [{ id: "u1", role: "user", text: "Can context be polluted?" }, { id: "a1", role: "assistant", text: "Select **relevant context** and verify original evidence.\n\n- Keep the source traceable.\n- Exclude unrelated history.\n\n```ts\nconst context = selectedSources;\n```\n\n| Source | Status |\n| --- | --- |\n| Original paper | Verified |" }, { id: "u2", role: "user", text: "How can I verify the sources?" }, { id: "a2", role: "assistant", text: "Inspect the original source material." }] };
source.actor = { name: "Research reviewer with a deliberately long role name", kind: "role" };
source.messages[1].model = "research-model-with-a-deliberately-long-identifier";
source.messages[1].text += "\n\nThe conclusion separates display summaries from authoritative source evidence. ".repeat(5);
const summary = { topic: "Context boundaries", takeaway: "Use only selected evidence in model requests.", brief: "Use only selected evidence in model requests.\n\nThe complete conversation remains available for verification.", abstract: "Select relevant context and verify original evidence. Keep the source traceable. Exclude unrelated history.", kind: "generated" };
source.messages.splice(2, 0, { id: "tool1", role: "tool", text: "Verified source" });
const branch = { sessionId: "branch", branchedFrom: { sessionId: "source", messageId: "a1", inheritedUserMessageIds: ["copy-u1"] }, messages: [{ id: "copy-u1", role: "user", text: source.messages[0].text }, { id: "copy-a1", role: "assistant", text: source.messages[1].text }, { id: "u3", role: "user", text: "Explain this selected passage." }, { id: "a3", role: "assistant", text: "This is an independent branch, within the same project graph." }] };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const path = resolve(root, `.${decodeURIComponent(pathname === "/" ? "/index.html" : pathname)}`);
    assert.ok(path.startsWith(resolve(root) + sep));
    res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[extname(path)] ?? "application/octet-stream");
    res.end(await readFile(path));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
const checks = [], errors = [];
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const [name, width, height, mode] of [["desktop-light", 1440, 1000, "light"], ["desktop-dark", 1440, 1000, "dark"], ["mobile", 390, 844, "light"]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    page.on("pageerror", error => errors.push(String(error)));
    await page.addInitScript(({ source, branch, mode, summary }) => {
      window.navigation = [];
      let current = branch;
      const listeners = new Set();
      window.moderaPlugin = {
        ready: async () => {},
        snapshot: async () => ({ locale: "en", theme: { mode, accent: "#3978f6", colors: {} }, conversation: current, view: { data: { nativeConversation: true, nodeSummaries: [{ id: "source:u1", summary }], transcripts: [source, branch], positions: [], warnings: [] } } }),
        onChanged: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        onThemeChanged: () => () => {},
        action: async () => {},
        focusConversationMessage: async (messageId, sessionId) => { window.navigation.push({ messageId, sessionId }); current = sessionId === "source" ? source : branch; listeners.forEach(listener => listener()); },
      };
    }, { source, branch, mode, summary });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await expect(page.locator(".react-flow__edge")).toHaveCount(2);
    await page.locator('[data-id="source:u1"] button[aria-label="Open conversation details"]').click();
    await expect.poll(() => page.evaluate(() => window.navigation.at(-1))).toEqual({ messageId: "u1", sessionId: "source" });
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await expect(page.locator("textarea")).toHaveCount(0);
    await page.screenshot({ path: resolve(artifacts, `${name}.png`) });
    const fold = page.locator('[data-id="source:u1"] button[aria-label="Toggle node collapse"]');
    if (await fold.getAttribute("aria-expanded") === "false") await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-id="source:u1"] .cv-turn-summary')).toContainText(summary.takeaway);
    await page.screenshot({ path: resolve(artifacts, `${name}-summary.png`) });
    await page.locator('[data-id="source:u1"]').getByRole("button", { name: "Answer", exact: true }).click();
    await expect(page.locator('[data-id="source:u1"] .cv-turn-prose strong')).toHaveText("relevant context");
    await expect(page.locator('[data-id="source:u1"] pre')).toContainText("selectedSources");
    await expect(page.locator('[data-id="source:u1"] table')).toHaveCount(1);
    const card = page.locator('[data-id="source:u1"]');
    await expect(card.locator(".cv-turn-model")).toHaveAttribute("title", source.messages[1].model);
    await expect(card.locator(".cv-turn-actor")).toHaveAttribute("title", source.actor.name);
    await expect(card.locator(".cv-turn-tools")).toHaveText("1");
    assert.equal(await card.evaluate(element => {
      const header = element.querySelector(".cv-turn-meta").getBoundingClientRect();
      return [...element.querySelectorAll(".cv-turn-meta > *")].some(child => { const r = child.getBoundingClientRect(); return r.left < header.left - 1 || r.right > header.right + 1; });
    }), false);
    await card.locator('button[aria-label="Node actions"]').click();
    await expect(page.getByRole("menu", { name: "Node actions" })).toBeVisible();
    await page.screenshot({ path: resolve(artifacts, `${name}-node-menu.png`) });
    await page.getByRole("menuitem", { name: "Collapse node", exact: true }).click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await card.locator('button[aria-label="View tool activity"]').click();
    await expect.poll(() => page.evaluate(() => window.navigation.at(-1))).toEqual({ messageId: "u1", sessionId: "source" });
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await page.screenshot({ path: resolve(artifacts, `${name}-folded.png`) });
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    checks.push(`${name}: shared graph, native focus, no duplicate composer, no overflow`);
    await page.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(resolve(artifacts, "result.json"), JSON.stringify({ simulatedBridge: true, checks }, null, 2));
  console.log(`Canvas browser passed: ${artifacts}`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
