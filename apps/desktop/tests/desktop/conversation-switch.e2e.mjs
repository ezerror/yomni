import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const results =
  process.env.YOMNI_SWITCH_RESULTS ?? join(host, "artifacts/desktop");
await mkdir(results, { recursive: true });
const artifacts = await mkdtemp(join(results, "switch-"));
const profile = join(artifacts, "profile");
const configPath = join(artifacts, "config.yml");
const matched = process.env.YOMNI_SWITCH_MATCH_T3 === "1";
const timingOnly = process.env.YOMNI_SWITCH_TIMING_ONLY === "1";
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
  if (process.env.YOMNI_SWITCH_DARK === "1") {
    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await resizeNativeWorkbench(app, page, 860, 720);
  }
  if (matched) await resizeNativeWorkbench(app, page, 1100, 782);
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Switch benchmark",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === projectPath,
  );
  assert.ok(project);
  // A non-default policy makes a late approval trigger observable, even when
  // the toolbar has the expected number of buttons from the first frame.
  await call("toolsManagement", "setApprovalMode", { projectId: project.id, access: "review" });
  const conversations = [];
  const longHistory = process.env.YOMNI_SWITCH_LONG === "1";
  const multipleTurns = longHistory || matched || process.env.YOMNI_SWITCH_MULTITURN === "1";
  const count = longHistory ? 240 : 24;
  for (const title of ["Switch Alpha", "Switch Beta"]) {
    const conversation = await write("create", project.id);
    const marker = crypto.randomUUID();
    await write("update", conversation.id, { title });
    const batch = [];
    for (let index = 0; index < count; index++) {
      const message = {
        id: index === count - 1 ? marker : crypto.randomUUID(),
        role: multipleTurns && index % 2 === 0 ? "user" : "assistant",
        content:
          index === count - 1
            ? `${title} visible reply`
            : `### ${title} — turn ${index}\n\nAn example with **Markdown**.\n\n\`\`\`ts\nconst value = ${index};\n\`\`\``,
        createdAt: new Date().toISOString(),
      };
      if (longHistory) batch.push(message);
      else if (multipleTurns)
        await write("appendMessage", conversation.id, message, project.id);
      else await write("appendUiMessage", conversation.id, project.id, message);
    }
    if (longHistory)
      await call("workflowRuns", "appendToolTurn", { args: [conversation.id, batch] });
    if (multipleTurns) await write("update", conversation.id, { title });
    conversations.push({ id: conversation.id, marker, title });
  }
  const sidebar = (id) =>
    page
      .locator(`.app-sidebar [data-sidebar-session="${id}"]`)
      .filter({ visible: true })
      .last();
  const tabs = page.locator(".conversation-tabs");
  const message = (id) =>
    page.locator(`.conversation-scroller [data-message-id="${id}"]:visible`).first();
  const [alpha, beta] = conversations;
  await sidebar(alpha.id).click();
  await expect(message(alpha.marker)).toBeVisible();
  await expect(page.locator(".workbench-chat .composer:visible").first()).toBeVisible();
  await expect(page.locator(".project-access-dialog:visible, .approval-mode-popover:visible")).toHaveCount(0);
  await expect(message(alpha.marker)).toBeInViewport();
  const draftOwner = await page.evaluateHandle(() => {
    const links = globalThis.__yomniTrustedRenderer?.composerDraftLinks;
    return [...(links?.values() ?? [])].find((link) => link.current)?.current;
  });
  const samples = [];
  const cpu =
    process.env.YOMNI_SWITCH_CPU === "1"
      ? await page.context().newCDPSession(page)
      : undefined;
  if (cpu) {
    await cpu.send("Profiler.enable");
    await cpu.send("Profiler.start");
  }
  for (let index = 0; index < 13; index++) {
    const to = index % 2 === 0 ? beta : alpha;
    const via = matched || index < 7 ? "sidebar" : "tab";
    await page.evaluate(
        ({ to, debug, index }) => {
        window.conversationSwitchSample = new Promise((resolve) => {
          document.addEventListener(
            "pointerdown",
            () => {
              const start = performance.now();
              const activeTranscript = ".conversation-scroller:not([data-conversation-visible=false] *, [data-presented=false] *)";
              const rect = (id) => document
                .querySelector(`${activeTranscript} [data-message-id="${id}"]`)
                ?.getBoundingClientRect();
              performance.mark(`switch-start-${index}`);
              const frames = [];
              const transcriptRect = () =>
                document
                  .querySelector(`${activeTranscript} .messages`)
                  ?.getBoundingClientRect();
              const originalHeight = transcriptRect()?.height ?? 0;
              let minHeight = originalHeight;
              let maxHeight = originalHeight;
              const layoutChanges = [];
              let missingEditorFrames = 0;
              const windowBar = document.querySelector(".yomni-status-bar:not([data-status-active=false] *)");
              const hadActions = !!windowBar?.querySelector("button");
              let missingBarFrames = 0;
              let wrongPolicyFrames = 0;
              const composerRect = () =>
                document.querySelector(".workbench-chat .composer-with-accessory:not([data-conversation-visible=false] *)")
                  ?.getBoundingClientRect();
              const initialComposer = composerRect();
              let composerMovementPx = 0;
              let previousLayout = "";
              let previousFrame = "";
              let stable;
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
              let interactive;
              let prepared;
              let lastFrame = 0;
              let maxFrameGap = 0;
              let stalls = 0;
              const sample = () => {
                totalFrames++;
                const elapsed = performance.now() - start;
                const gap = elapsed - lastFrame;
                maxFrameGap = Math.max(maxFrameGap, gap);
                if (gap > 35) stalls++;
                lastFrame = elapsed;
                const viewport = transcriptRect();
                const height = viewport?.height ?? 0;
                const dock = document.querySelector(
                  ".workbench-chat .composer-with-accessory:not([data-conversation-visible=false] *)",
                );
                const editors = [...(dock?.querySelectorAll(".composer") ?? [])].filter(
                  (editor) => editor.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
                    editor.getBoundingClientRect().height,
                );
                const editor = editors[0];
                if (editors.length !== 1)
                  missingEditorFrames++;
                const composer = composerRect();
                if (initialComposer && composer)
                  composerMovementPx = Math.max(
                    composerMovementPx,
                    Math.abs(initialComposer.y - composer.y),
                    Math.abs(initialComposer.height - composer.height),
                  );
                if (debug) {
                  const layout = JSON.stringify([
                    Math.round(height),
                    dock?.offsetHeight,
                    dock && getComputedStyle(dock).minBlockSize,
                    dock?.style.getPropertyValue(
                      "--conversation-composer-height",
                    ),
                    Boolean(editor),
                    Array.from(
                      document
                        .querySelector(".conversation-scroller")
                        ?.closest(".workspace")?.children ?? [],
                    ).map((node) => [
                      node.className,
                      Math.round(node.getBoundingClientRect().height),
                    ]),
                    Array.from(dock?.children ?? []).map((node) => [
                      node.className,
                      Math.round(node.getBoundingClientRect().height),
                      getComputedStyle(node).marginBlockEnd,
                    ]),
                    document
                      .querySelector(".yomni-status-bar")
                      ?.getBoundingClientRect().height,
                  ]);
                  if (layout !== previousLayout)
                    layoutChanges.push([
                      Math.round(elapsed),
                      JSON.parse(layout),
                    ]);
                  previousLayout = layout;
                }
                minHeight = Math.min(minHeight, height);
                maxHeight = Math.max(maxHeight, height);
                const next = rect(to);
                const visible = (item) => viewport && item?.height &&
                  item.bottom > viewport.top && item.top < viewport.bottom;
                const status = document.querySelector(".yomni-status-bar:not([data-status-active=false] *)");
                if (!status || status !== windowBar || (hadActions && !status.querySelector("button")))
                  missingBarFrames++;
                const controls = (node) => [...(node?.querySelectorAll("button") ?? [])]
                  .filter(button => button.checkVisibility({ visibilityProperty: true }))
                  .map(button => [button.getAttribute("aria-label"), button.disabled, button.textContent]);
                const blanks = [...document.querySelectorAll(
                  `${activeTranscript} .virtual-turn-body[data-rendered=false]`,
                )].filter(item => visible(item.getBoundingClientRect())).length;
                const pane = editor?.closest('.conversation-pane[data-conversation-visible="true"]');
                const toolbar = pane?.querySelector(".topbar");
                const frame = JSON.stringify([
                  visible(next), next?.y, height, composer?.y, composer?.height,
                  controls(editor), controls(status), controls(toolbar), pane?.dataset.conversationPrepared, blanks,
                ]);
                if (frame !== previousFrame) stable = elapsed;
                previousFrame = frame;
                const hasVisibleMessage = [...document.querySelectorAll(
                  `${activeTranscript} [data-message-id]`,
                )].some(item => visible(item.getBoundingClientRect()));
                if (!hasVisibleMessage || blanks) frames.push(elapsed);
                if (visible(next)) {
                  first ??= elapsed;
                  const policy = editor?.querySelector(".approval-project-trigger");
                  if (policy?.dataset.mode !== "review" || !policy.checkVisibility({ visibilityProperty: true }))
                    wrongPolicyFrames++;
                  if (editor?.querySelector('textarea:enabled:not([readonly]), [contenteditable="true"]'))
                    interactive ??= elapsed;
                  if (interactive !== undefined && !blanks && status === windowBar &&
                      (!hadActions || status?.querySelector("button")) &&
                      pane?.dataset.conversationPrepared === "true" &&
                      toolbar?.querySelector("button") && toolbar.getBoundingClientRect().height)
                    prepared ??= elapsed;
                  last ??= next.y;
                  if (Math.abs(last - next.y) > 1) {
                    last = next.y;
                    firstMovement = elapsed;
                  }
                }
                if (elapsed > 8000 ||
                    (prepared !== undefined && elapsed > Math.max(prepared + 600, (stable ?? 0) + 250))) {
                  observer.disconnect();
                  resolve({
                    ms: first === undefined ? undefined : stable,
                    firstTargetMs: first,
                    interactiveMs: interactive,
                    preparedMs: prepared,
                    maxFrameGapMs: maxFrameGap,
                    stallsOver35Ms: stalls,
                    commitMs: commit,
                    frames: totalFrames,
                    missingEditorFrames,
                    missingBarFrames,
                    wrongPolicyFrames,
                    composerMovementPx,
                    blankFrames: frames,
                    heightRangePx: Number((maxHeight - minHeight).toFixed(2)),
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
      {
        to: to.marker,
        debug: process.env.YOMNI_SWITCH_TRACE_LAYOUT === "1",
        index,
      },
    );
    if (via === "sidebar") await sidebar(to.id).click();
    else await tabs.getByRole("tab", { name: to.title, exact: true }).click();
    const sample = await page.evaluate(() => window.conversationSwitchSample);
    if (sample.ms === undefined) {
      const state = await page.evaluate((marker) => ({
        panes: [...document.querySelectorAll(".conversation-pane")].map(pane => {
          const viewport = pane.querySelector(".messages");
          const bounds = viewport?.getBoundingClientRect();
          const target = pane.querySelector(`[data-message-id="${marker}"]`)?.getBoundingClientRect();
          const placeholders = [...(viewport?.querySelectorAll(".virtual-turn-body[data-rendered=false]") ?? [])];
          return {
            visible: pane.getAttribute("data-conversation-visible"),
            prepared: pane.getAttribute("data-conversation-prepared"),
            geometry: pane.getAttribute("data-conversation-geometry"),
            rows: pane.querySelectorAll("[data-message-id]").length,
            editors: pane.querySelectorAll(".composer").length,
            height: bounds?.height,
            scroll: viewport?.scrollTop,
            scrollHeight: viewport?.scrollHeight,
            targetOffset: target && bounds ? target.top - bounds.top : undefined,
            placeholders: placeholders.filter(item => {
              const rect = item.getBoundingClientRect();
              return bounds && rect.bottom > bounds.top && rect.top < bounds.bottom;
            }).length,
          };
        }),
        footers: [...document.querySelectorAll(".workspace-status-bar-view")].map(footer => ({
          visible: footer.getAttribute("data-status-active"),
          controls: footer.querySelectorAll("button").length,
          prepared: footer.querySelector("[data-status-prepared]")?.getAttribute("data-status-prepared"),
        })),
      }), to.marker);
      await writeFile(join(artifacts, "incomplete-switch.json"), JSON.stringify({ sample, state }, null, 2));
      console.log(artifacts, JSON.stringify(state));
    }
    assert.ok(sample.ms !== undefined, "The target reply must render");
    assert.ok(sample.interactiveMs !== undefined, "The selected editor must be usable with the target reply");
    assert.ok(sample.preparedMs !== undefined, "The complete editor, toolbar and window actions must be ready together");
    samples.push({ via, firstVisit: index === 0, ...sample });
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify(samples, null, 2),
    );
    console.log(samples.at(-1));
  }
  if (cpu) {
    const { profile } = await cpu.send("Profiler.stop");
    await writeFile(
      join(artifacts, "switch.cpuprofile"),
      JSON.stringify(profile),
    );
    await cpu.detach();
  }
  const warm = samples.filter(({ firstVisit }) => !firstVisit)
    .map(({ ms }) => ms)
    .sort((a, b) => a - b);
  const middle = Math.floor(warm.length / 2);
  const median = warm.length % 2
    ? warm[middle]
    : (warm[middle - 1] + warm[middle]) / 2;
  console.log({ artifacts, median });
  if (timingOnly && matched && process.env.YOMNI_SWITCH_OBSERVE_ONLY !== "1")
    assert.ok(median <= 31, `Expected a warm median at most 31 ms, got ${median} ms`);
  if (!timingOnly && process.env.YOMNI_SWITCH_OBSERVE_ONLY !== "1") {
    assert.ok(
      await draftOwner.evaluate((owner) => owner && !owner.signal.aborted),
      "Switching sessions in one account must retain the draft owner",
    );
    assert.ok(
      samples.every(({ blankFrames }) => !blankFrames.length),
      "A switch must not paint a frame without either conversation",
    );
    assert.ok(
      samples.every(({ missingBarFrames }) => missingBarFrames === 0),
      "Changing conversations must preserve the window status bar and its actions",
    );
    assert.ok(
      samples.every(({ wrongPolicyFrames }) => wrongPolicyFrames === 0),
      "Every visible target frame must show the project's actual approval mode",
    );
    assert.ok(
      samples.every(({ missingEditorFrames }) => missingEditorFrames === 0),
      "The outgoing editor must remain visible until the incoming editor can mount",
    );
    assert.ok(
      samples.every(({ heightRangePx }) => heightRangePx <= 0.5),
      "Switching between comparable transcripts must preserve the message viewport",
    );
    assert.ok(
      samples.every(({ composerMovementPx }) => composerMovementPx <= 0.5),
      "Switching between comparable transcripts must preserve the composer position and height",
    );
    assert.ok(
      samples.every(
        ({ lastVerticalMovementMs }) => lastVerticalMovementMs === undefined,
      ),
      "The target reply must stay in place once it is visible",
    );
    const editor = page.getByRole("textbox", { name: /^(Message|消息)$/ });
    const viewport = page.locator(".conversation-scroller .messages:visible");
    const scrollTop = () => viewport.evaluate((element) => element.scrollTop);
    await editor.fill("Draft for Beta");
    if (multipleTurns) {
      await viewport.evaluate((element) => {
        element.scrollTop = 120;
      });
      await expect.poll(scrollTop).toBe(120);
      // Let the scroll event save the reading position before switching.
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
    }
    await sidebar(alpha.id).click();
    await expect(message(alpha.marker)).toBeVisible();
    await expect(editor).toHaveValue("");
    await editor.fill("Draft for Alpha");
    await sidebar(beta.id).click();
    await expect(editor).toHaveValue("Draft for Beta");
    if (multipleTurns) await expect.poll(scrollTop).toBeCloseTo(120, 0);
    await sidebar(alpha.id).click();
    await expect(editor).toHaveValue("Draft for Alpha");
    if (longHistory) {
      const pane = page.locator('.conversation-pane[data-conversation-visible="true"]');
      const ticks = pane.locator(".yomni-message-scroller-ticks button");
      await expect(ticks).toHaveCount(count / 2);
      await expect(ticks.first()).toHaveAccessibleName(/Switch Alpha.*turn 0/);
      await ticks.first().click();
      await expect(pane.locator(".conversation-turn").first().locator(".message-row.user")).toBeInViewport();
      await expect(editor).toHaveValue("Draft for Alpha");
    }
    await page.getByRole("button", { name: /^(Search chats|搜索对话)$/i }).click();
    const search = page.getByRole("combobox", {
      name: /搜索对话或运行命令|Search chats or run a command/i,
    });
    await expect(search).toBeFocused();
    await page.keyboard.type("Switch Beta");
    await expect(search).toHaveValue("Switch Beta");
    await expect(page.getByRole("option", { name: /Switch Beta/ }).first()).toBeVisible();
    await page.screenshot({ path: join(artifacts, "search.png") });
    await page.keyboard.press("Escape");
    await expect(search).toBeHidden();
    if (!longHistory) {
      await verifyDeferredReply(page, write, project, sidebar, message);
      await verifyCompletedTasks(page, write, profile, project, sidebar, beta);
      await verifyProjectHandoff(page, call, write, sidebar, project, beta);
    }
  }
  await draftOwner.dispose();
  await page.screenshot({ path: join(artifacts, "conversation.png") });
} finally {
  await app.close();
}


// Hold a real worker request until the next reply is on screen. A late
// re-alignment after a blank or displaced frame must not satisfy this test.
async function verifyDeferredReply(page, write, project, sidebar, message) {
  const earlier = "Previous answer, parsed asynchronously. **Content**.\n\n".repeat(60);
  const marker = crypto.randomUUID();
  const conversation = await write("create", project.id);
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (value, ...rest) {
      if (value?.content?.startsWith?.("Previous answer, parsed asynchronously.")) {
        window.releaseEarlier = () => send.call(this, value, ...rest);
        Worker.prototype.postMessage = send;
        return;
      }
      return send.call(this, value, ...rest);
    };
  });
  for (const [role, content, id = crypto.randomUUID()] of [
    ["user", "First question"],
    ["assistant", earlier],
    ["user", "Last question"],
    ["assistant", "Latest answer.\n\n".repeat(55), marker],
  ]) {
    await write("appendMessage", conversation.id, {
      id, role, content, createdAt: new Date().toISOString(),
    }, project.id);
  }
  await write("update", conversation.id, { title: "Deferred Markdown" });
  await sidebar(conversation.id).click();
  const reply = message(marker);
  await expect(reply).toBeInViewport();
  await page.waitForFunction(() => !!window.releaseEarlier);
  const motion = await reply.evaluate(async (node) => {
    const pane = node.closest(".messages");
    const y = () => node.getBoundingClientRect().top;
    const start = y();
    if (!pane.querySelector(".markdown-render-pending")) throw Error("Missing pending document");
    window.releaseEarlier();
    const limit = performance.now() + 5000;
    let drift = 0, settled = 0;
    while (settled < 3) {
      if (performance.now() > limit) throw Error("Markdown never settled");
      await new Promise(requestAnimationFrame);
      drift = Math.max(drift, Math.abs(y() - start));
      if (pane.querySelector(".markdown-render-block")) settled++;
    }
    return drift;
  });
  expect(motion).toBeLessThan(2);
}

async function verifyCompletedTasks(page, write, profile, project, sidebar, previous) {
  const session = await write("create", project.id);
  const tasks = Array.from({ length: 8 }, (_, index) => ({
    id: crypto.randomUUID(), content: `Completed item ${index + 1}`, status: "completed",
  }));
  const store = join(profile, "data/plugins/storage/yomni.todo");
  await mkdir(store, { recursive: true });
  const key = createHash("sha256").update(session.id).digest("hex");
  await writeFile(join(store, `${key}.json`), JSON.stringify(tasks));
  await write("appendMessage", session.id, {
    id: crypto.randomUUID(), role: "user", content: "Check tasks", createdAt: new Date().toISOString(),
  }, project.id);
  await write("appendMessage", session.id, {
    id: crypto.randomUUID(), role: "assistant", content: "All tasks finished", createdAt: new Date().toISOString(),
  }, project.id);
  await write("update", session.id, { title: "Finished tasks" });

  // Watch from before the click. A later effect closing the list or a
  // successful retry after exposing just the reply would miss the first frame.
  await page.evaluate((id) => {
    window.firstTaskFrame = new Promise((resolve) => {
      const inspect = () => {
        const pane = document.querySelector(`[data-conversation-id="${id}"][data-conversation-visible=true]`);
        if (!pane?.querySelector("[data-message-id]")?.getBoundingClientRect().height) {
          requestAnimationFrame(inspect);
          return;
        }
        const list = pane.querySelector(".yomni-reference-todo");
        resolve(list?.offsetHeight ? list.querySelector("button")?.getAttribute("aria-expanded") : "missing");
      };
      requestAnimationFrame(inspect);
    });
  }, session.id);
  await sidebar(session.id).click();
  const active = page.locator("[data-conversation-visible=true] .yomni-reference-todo");
  await expect(active).toBeVisible();
  expect(await page.evaluate(() => window.firstTaskFrame)).toBe("false");
  const disclosure = active.locator("button").first();
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(active.locator("li")).toHaveCount(tasks.length);
  await sidebar(previous.id).click();
  await expect(page.locator(
    `[data-conversation-id="${previous.id}"][data-conversation-visible=true] .composer`,
  )).toBeInViewport();
  await expect(active).toHaveCount(0);
}

async function verifyProjectHandoff(page, call, write, sidebar, project, previous) {
  const path = join(artifacts, "adjacent-project");
  await mkdir(path);
  await call("projectOperations", "importDirectory", { path, displayName: "Another project" });
  const destination = (await call("projects", "list")).items.find(item => item.path === path);
  assert.ok(destination);
  const target = await write("create", destination.id);
  await write("update", target.id, { title: "Adjacent discussion" });
  const marker = crypto.randomUUID();
  await write("appendUiMessage", target.id, destination.id, {
    id: marker, role: "assistant", content: "Reply from adjacent project",
    createdAt: new Date().toISOString(),
  });
  for (const id of [project.id, destination.id]) {
    const toggle = page.locator(`.project-tree[data-project-id="${id}"] .project-select`).first();
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  }
  const pane = id => page.locator(`[data-conversation-visible=true][data-conversation-id="${id}"]`);
  const editor = id => pane(id).getByRole("textbox", { name: /^(Message|消息)$/ });
  await sidebar(previous.id).click();
  await expect(editor(previous.id)).toHaveValue("Draft for Beta");
  await expect(sidebar(target.id)).toBeVisible();

  // A local re-selection can race a remote project lookup, even inside
  // one event turn. The queued project change must not win afterward.
  await page.evaluate(([other, original]) => {
    const find = id => Array.from(document.querySelectorAll(`[data-sidebar-session="${id}"]`))
      .find(node => node.offsetWidth);
    find(other).click();
    find(original).click();
  }, [target.id, previous.id]);
  await expect(page.locator(".conversation-scope[inert]")).toHaveCount(0);
  await expect(editor(previous.id)).toBeEditable();
  expect((await call("projects", "list")).activeId).toBe(project.id);

  await page.evaluate(() => {
    window.handoffSamples = [];
    const observe = () => {
      const visible = [...document.querySelectorAll(".workbench-chat .workspace")]
        .filter(node => node.offsetHeight && node.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
      const ready = visible.length === 1 && visible[0].querySelector(".composer")?.offsetHeight &&
        visible[0].querySelector(".messages [data-message-id]") &&
        visible[0].querySelector(".topbar button") && document.querySelector(".yomni-status-bar button");
      window.handoffSamples.push(!!ready);
      window.handoffFrame = requestAnimationFrame(observe);
    };
    window.handoffFrame = requestAnimationFrame(observe);
  });
  await sidebar(target.id).click();
  await expect(editor(target.id)).toBeEditable();
  await expect(editor(target.id)).toHaveValue("");
  await expect(pane(target.id).getByText("Reply from adjacent project")).toBeInViewport();
  const samples = await page.evaluate(() => {
    cancelAnimationFrame(window.handoffFrame);
    return window.handoffSamples;
  });
  expect(samples.length).toBeGreaterThan(0);
  expect(samples).not.toContain(false);
  await sidebar(previous.id).click();
  await expect(editor(previous.id)).toHaveValue("Draft for Beta");

  // Message links also switch projects, but must retain their scroll target.
  await page.evaluate(url => window.dispatchEvent(
    new CustomEvent("yomni.open-conversation-link", { detail: url }),
  ), `yomni://conversations/${target.id}?message=${marker}`);
  await expect(page.locator(`[data-message-id="${marker}"]:visible`).first()).toBeInViewport();
  await sidebar(previous.id).click();
  await expect(editor(previous.id)).toHaveValue("Draft for Beta");
}
