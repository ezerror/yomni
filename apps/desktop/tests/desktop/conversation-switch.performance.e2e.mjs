import { tmpdir } from "node:os";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { workbenchPage } from "./native-services.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = process.env.YOMNI_SWITCH_RECORDS;
if (!source)
  throw Error(
    "Set YOMNI_SWITCH_RECORDS to a local Yomni records directory containing four tool conversations",
  );
// Consume each requested size exactly once, even when multiple records match.
const sizes = process.env.YOMNI_SWITCH_SIZES?.split(",").map(Number);
if (sizes && (sizes.length !== 4 || sizes.some((n) => !Number.isSafeInteger(n) || n <= 0)))
  throw Error("Set YOMNI_SWITCH_SIZES to four positive message counts");
const artifacts = await mkdtemp(join(tmpdir(), "conversation-switch-"));
const profile = join(artifacts, "profile");
const configPath = join(artifacts, "config.yml");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));

const records = join(
  profile,
  "data/plugins/storage/yomni.conversations/records",
);
await mkdir(records, { recursive: true });
const ids = [];

let app, page;
try {
  for (const name of await readdir(source)) {
    if (!name.endsWith(".jsonl")) continue;
    const raw = await readFile(join(source, name), "utf8");

    // Replay the final message list only. Native sessions can replace
    // history during an edit and append new messages in later commits.
    // Do not copy workspace paths, live run events, drafts or credentials.
    const lines = raw.trimEnd().split("\n");
    const row = JSON.parse(lines[0]);
    if (row.action?.kind !== "created") continue;
    let messages = row.action.value.initial?.messages ?? [];
    let revision = row.cursor;
    let deleted = row.action.value.initial?.deletedAt;
    for (const line of lines.slice(1)) {
      const { cursor, action } = JSON.parse(line);
      const update = action?.value;
      if (action?.kind !== "committed" || update.expectedRevision !== revision)
        throw Error("Source conversation contains an incomplete revision");
      revision = cursor;
      if (update.patch && "deletedAt" in update.patch) deleted = update.patch.deletedAt;
      if (update.messages) messages = update.messages;
      else if (update.appendMessages) messages = messages.concat(update.appendMessages);
    }
    if (
      deleted ||
      !messages.length ||
      (sizes && !sizes.includes(messages.length)) ||
      !messages.some((m) => m.role === "tool") ||
      !(messages.every((m) => m.id.includes("codex")) ||
        messages.some((m) => m.metadata?.native?.sourceRunId))
    )
      continue;
    if (sizes) sizes.splice(sizes.indexOf(messages.length), 1);
    const id = crypto.randomUUID();
    row.action.value = {
      id,
      title: "Replay " + ids.length,
      initial: { messages },
    };
    ids.push(id);
    console.log(messages.length, JSON.stringify(messages).length);
    const file = join(records, id + ".jsonl");

    await writeFile(file, JSON.stringify(row) + "\n");
    if (ids.length === 4) break;
  }
  expect(ids.length).toBe(4);
  const plugins =
    process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env: {
      ...process.env,
      YOMNI_TEST_DATA: profile,
      YOMNI_DATA_DIR: profile,
      YOMNI_DEFAULT_CONFIG: configPath,
      YOMNI_PLUGINS_DIR: plugins,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
      ELECTRON_RENDERER_URL: "",
    },
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);

  await page.context().setOffline(true);
  const selector = (id) => '.app-sidebar [data-sidebar-session="' + id + '"]';
  await page
    .locator(selector(ids[3]))
    .filter({ visible: true })
    .last()
    .waitFor();

  // Begin at an interactive workspace, including its independent status
  // controls. Conversation preload state is reported per selection.
  await page.locator('.yomni-status-bar:not([data-status-active="false"] *) button')
    .filter({ visible: true }).first().waitFor();
  const cdp = await page.context().newCDPSession(page);
  const measure = async (order) => {
    await page.waitForTimeout(120);
    const result = page.evaluate(
      async ({ ids, order }) => {
        const id = ids[order.at(-1)];
        const matches = (visible = false) =>
          document.querySelector(
            '.conversation-pane[data-conversation-id="' + id + '"]' +
              (visible ? '[data-conversation-visible="true"]' : ""),
          );
        const status = () =>
          document.querySelector('.yomni-status-bar:not([data-status-active="false"] *)');
        const statusBar = status();
        const visible = (node) =>
          node?.offsetWidth > 0 && node.checkVisibility({ visibilityProperty: true });
        const buttons = (root) => [...(root?.querySelectorAll("button") ?? [])].filter(visible);
        const baselineButtons = buttons(statusBar).length;
        const rect = (node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [x, y, width, height].map(Math.round);
        };
        const signature = (nodes) =>
          nodes.map((node) => [node.ariaLabel, node.disabled, ...rect(node)]);
        let prepared;
        const start = await new Promise((resolve) => {
          let remaining = order.length;
          function click(e) {
            if (--remaining === 0) {
              document.removeEventListener("click", click, true);
              prepared = matches()?.dataset.conversationPrepared === "true";
              resolve(e.timeStamp);
            }
          }
          document.addEventListener("click", click, true);
        });
        let viewportReady, firstComplete, stable, state, previous = start, maxGap = 0;
        for (;;) {
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          const elapsed = Math.round(now - start);
          maxGap = Math.max(maxGap, Math.round(now - previous));
          previous = now;
          if (elapsed > 8000) throw Error("The conversation did not settle");
          const bar = status();
          const footer = buttons(bar);
          if (!footer.length || (baselineButtons && bar !== statusBar))
            throw Error(footer.length ? "Window status bar was replaced" : "Window status controls disappeared during a switch");
          const pane = matches(true);
          if (!pane) {
            if (viewportReady != null) throw Error("Selected conversation disappeared");
            continue;
          }
          const viewport = pane.querySelector(".messages");
          const bounds = viewport?.getBoundingClientRect();
          const intersects = (node) => {
            const r = node.getBoundingClientRect();
            return Math.min(r.bottom, bounds.bottom) - Math.max(r.top, bounds.top) > 2;
          };
          const messages = bounds &&
            [...viewport.querySelectorAll("[data-message-id]")].filter(
              (el) => intersects(el) && visible(el) && el.innerText.trim(),
            );
          const messageVisible = !!messages?.length;
          const placeholder =
            bounds &&
            [...viewport.querySelectorAll('.virtual-turn-body[data-rendered="false"]')].some(intersects);
          if (messageVisible && !placeholder) viewportReady ??= Math.round(performance.now() - start);
          const topbar = pane.querySelector(".topbar");
          const composer = pane.querySelector(".composer");
          const editor = composer?.querySelector('textarea:enabled,[contenteditable="true"]');
          const tools = buttons(topbar);
          const controls = buttons(composer);
          if (
            !messageVisible || placeholder || pane.dataset.conversationPrepared !== "true" ||
            !visible(editor) || !tools.length || !controls.length
          ) {
            if (firstComplete != null) throw Error("Conversation controls or messages disappeared");
            continue;
          }
          const next = JSON.stringify([
            rect(viewport), rect(topbar), rect(composer), rect(editor), rect(bar),
            messages.map(rect), signature(tools), signature(controls), signature(footer),
          ]);
          // Include the cost of any layout forced by the checks. Observe
          // subsequent frames so a late toolbar reflow resets the result.
          const ready = Math.round(performance.now() - start);
          firstComplete ??= ready;
          if (state !== next) {
            stable = ready;
            state = next;
          }
          if (ready >= 550 && ready - stable >= 250) {
            return {
              prepared, viewportReady, firstComplete, stable, maxGap,
              controls: controls.length, toolbar: tools.length, status: footer.length,
            };
          }
        }
      },
      { ids, order },
    );
    for (const i of order)
      await page
        .locator(selector(ids[i]))
        .filter({ visible: true })
        .last()
        .click();
    const sample = await result;
    console.log(order.join(","), JSON.stringify(sample));
    return sample;
  };
  const warm = [];
  const initial = [];
  const toolbars = [];
  for (let n = 0; n < 24; n++) {
    const index = n % 4;
    const sample = await measure([index]);
    if (n < 4) initial[index] = sample;
    else {
      expect(sample.controls).toBe(initial[index].controls);
      expect(sample.status).toBe(initial[index].status);
      // The toolbar grows as new conversation tabs are added in the first pass.
      toolbars[index] ??= sample.toolbar;
      expect(sample.toolbar).toBe(toolbars[index]);
      warm.push(sample);
    }
  }
  for (const key of ["viewportReady", "firstComplete", "stable", "maxGap"]) {
    const values = warm.map((sample) => sample[key]).sort((a, b) => a - b);
    console.log(key, { median: (values[9] + values[10]) / 2, p95: values[18], max: values[19] });
  }
  await cdp.send("HeapProfiler.collectGarbage");
  console.log(
    "heap MiB",
    Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576),
    await cdp.send("Memory.getDOMCounters"),
  );
  for (let n = 0; n < 10; n++) await measure([n % 2]);
  await measure([0, 2, 3]);
  await page.waitForTimeout(500);
  await expect(
    page.locator('[data-conversation-visible="true"]'),
  ).toHaveAttribute("data-conversation-id", ids[3]);

  // A full-page visit used to destroy the editor. Even after the editor was
  // retained, hidden intersection records could discard the visible turns.
  await measure([2]);
  const current = page.locator('[data-conversation-visible="true"]');
  const editor = current.locator('.composer textarea:enabled, .composer [contenteditable="true"]').first();
  await editor.click();
  await page.keyboard.insertText("retention check");
  await page.waitForTimeout(500);
  const original = await editor.evaluateHandle((input) => {
    const pane = input.closest(".conversation-pane");
    const viewport = pane.querySelector(".messages");
    const rect = viewport.getBoundingClientRect();
    const controls = [...viewport.querySelectorAll("button")].filter((button) => {
      const bounds = button.getBoundingClientRect();
      return bounds.width && bounds.bottom > rect.top && bounds.top < rect.bottom;
    });
    return { input, pane, viewport, controls };
  });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("yomni.open-settings")));
  await page.locator(".settings-content").waitFor({ state: "visible" });
  await page.locator(".workbench-home").waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  const checkReturn = original.evaluate(async ({ pane, viewport, input, controls }) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      if (![pane, viewport, input, ...controls].every((node) => node.isConnected)) return "unmounted";
      if (!pane.offsetHeight) continue;
      if (!input.offsetHeight || !viewport.offsetHeight) return "empty frame";
      if (!(input.value ?? input.textContent).includes("retention check")) return "draft lost";
      if (controls.some((button) => !button.offsetHeight)) return "missing control";
      return "ready";
    }
    return "timeout";
  });
  await page.locator(".studio-close:visible").click();
  expect(await checkReturn).toBe("ready");
  await original.dispose();
} finally {
  try {
    await app?.close();
  } finally {
    await rm(artifacts, { recursive: true, force: true, maxRetries: 5 });
  }
}
