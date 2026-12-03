import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const results =
  process.env.YOMNI_SWITCH_RESULTS ?? join(host, "artifacts/desktop");
await mkdir(results, { recursive: true });
const artifacts = await mkdtemp(join(results, "switch-"));
const profile = join(artifacts, "profile");
const configPath = join(artifacts, "config.yml");
const projectPath = join(artifacts, "project");
await mkdir(projectPath);
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const app = await electron.launch({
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
});
try {
  const page = await workbenchPage(app);
  await page.bringToFront();
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  await expect(
    page.getByRole("textbox", { name: /^(Message|消息)$/ }),
  ).toBeEditable({ timeout: 45000 });
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Switch benchmark",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === projectPath,
  );
  assert.ok(project);
  const conversations = [];
  for (const title of ["Switch Alpha", "Switch Beta"]) {
    const conversation = await write("create", project.id);
    const marker = crypto.randomUUID();
    await write("update", conversation.id, { title });
    for (let index = 0; index < 24; index++) {
      await write("appendUiMessage", conversation.id, project.id, {
        id: index === 23 ? marker : crypto.randomUUID(),
        role: "assistant",
        content:
          index === 23
            ? `${title} visible reply`
            : `### ${title} — turn ${index}\n\nAn example with **Markdown**.\n\n\`\`\`ts\nconst value = ${index};\n\`\`\``,
        createdAt: new Date().toISOString(),
      });
    }
    conversations.push({ id: conversation.id, marker, title });
  }
  const sidebar = (id) =>
    page
      .locator(`.app-sidebar [data-sidebar-session="${id}"]`)
      .filter({ visible: true })
      .last();
  const tabs = page.locator(".conversation-tabs");
  const message = (id) =>
    page.locator(`.conversation-scroller [data-message-id="${id}"]`).first();
  const [alpha, beta] = conversations;
  await sidebar(alpha.id).click();
  await expect(message(alpha.marker)).toBeVisible();
  const samples = [];
  for (let index = 0; index < 13; index++) {
    const [from, to] = index % 2 === 0 ? [alpha, beta] : [beta, alpha];
    const via = index < 7 ? "sidebar" : "tab";
    await page.evaluate(
      ({ from, to }) => {
        window.conversationSwitchSample = new Promise((resolve) => {
          document.addEventListener(
            "click",
            () => {
              const start = performance.now();
              const frames = [];
              const transcriptHeight = () =>
                document
                  .querySelector(".conversation-scroller .messages")
                  ?.getBoundingClientRect().height ?? 0;
              const originalHeight = transcriptHeight();
              let minHeight = originalHeight;
              let maxHeight = originalHeight;
              const layoutChanges = [];
              let previousLayout = "";
              let first;
              let commit;
              const observer = new MutationObserver(() => {
                if (commit === undefined && rect(to)?.height)
                  commit = performance.now() - start;
              });
              observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
              });
              let last;
              const rect = (id) =>
                document
                  .querySelector(
                    `.conversation-scroller [data-message-id="${id}"]`,
                  )
                  ?.getBoundingClientRect();
              const sample = () => {
                totalFrames++;
                const elapsed = performance.now() - start;
                const height = transcriptHeight();
                const dock = document.querySelector(
                  ".workbench-chat .composer-with-accessory",
                );
                const editor = dock?.querySelector(".composer");
                const layout = JSON.stringify([
                  Math.round(height),
                  dock?.offsetHeight,
                  dock && getComputedStyle(dock).minBlockSize,
                  dock?.style.getPropertyValue(
                    "--conversation-composer-height",
                  ),
                  Boolean(editor),
                ]);
                if (layout !== previousLayout)
                  layoutChanges.push([Math.round(elapsed), JSON.parse(layout)]);
                previousLayout = layout;
                minHeight = Math.min(minHeight, height);
                maxHeight = Math.max(maxHeight, height);
                const old = rect(from);
                const next = rect(to);
                if (!old?.height && !next?.height) frames.push(elapsed);
                if (next?.height) {
                  first ??= elapsed;
                  last ??= next.y;
                  if (Math.abs(last - next.y) > 1) {
                    last = next.y;
                    firstMovement = elapsed;
                  }
                }
                if (elapsed > (first === undefined ? 8000 : first + 250)) {
                  observer.disconnect();
                  resolve({
                    ms: first,
                    commitMs: commit,
                    frames: totalFrames,
                    blankFrames: frames,
                    heightRangePx: Math.round(maxHeight - minHeight),
                    layoutChanges,
                    lastVerticalMovementMs: firstMovement,
                  });
                } else requestAnimationFrame(sample);
              };
              let firstMovement;
              let totalFrames = 0;
              requestAnimationFrame(sample);
            },
            { capture: true, once: true },
          );
        });
      },
      { from: from.marker, to: to.marker },
    );
    if (via === "sidebar") await sidebar(to.id).click();
    else await tabs.getByRole("tab", { name: to.title, exact: true }).click();
    const sample = await page.evaluate(() => window.conversationSwitchSample);
    assert.ok(sample.ms !== undefined, "The target reply must render");
    samples.push({ via, firstVisit: index === 0, ...sample });
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify(samples, null, 2),
    );
    console.log(samples.at(-1));
  }
  if (process.env.YOMNI_SWITCH_OBSERVE_ONLY !== "1") {
    assert.ok(
      samples.every(({ blankFrames }) => !blankFrames.length),
      "A switch must not paint a frame without either conversation",
    );
    assert.ok(
      samples.every(({ heightRangePx }) => heightRangePx <= 32),
      "Rebinding the composer must not collapse the message viewport",
    );
  }
  await page.screenshot({ path: join(artifacts, "conversation.png") });
} finally {
  await app.close();
}
