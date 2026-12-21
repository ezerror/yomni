import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const hostRoot = fileURLToPath(
  new URL("../../../apps/desktop", import.meta.url),
);
const require = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url));
const { chromium, expect } = require("@playwright/test");
const { build } = require("esbuild");
process.chdir(hostRoot);
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

// Mount the shipped module without compiling its JSX again. Source-level tests
// use automatic JSX and cannot detect a missing classic React binding in dist.
const source = await readFile(
  (process.env.YOMNI_TEST_REVIEW_MODULE) ??
    fileURLToPath(new URL("../dist/ui/host.js", import.meta.url)),
  "utf8",
);
assert.ok(
  Buffer.byteLength(source) <= 4 * 1024 * 1024,
  "Packaged review renderer must fit the real host asset limit",
);
const artifacts = resolve("artifacts/desktop/git-panel-mount");
await mkdir(artifacts, { recursive: true });
const harness = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import * as React from "react";
      import { createRoot } from "react-dom/client";
      import { configurePluginModules, loadPluginComponent as loadTrustedComponent } from "@yomni/ui/plugin-module";
      import { usePagePreparation } from "@yomni/ui-runtime";
      configurePluginModules({ uiRuntime: { usePagePreparation, usePluginUi: () => ({ accountKey: "" }) } });
      window.mountErrors = [];
      window.workerMessages = [];
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(...args) { super(...args); this.addEventListener("message", event => window.workerMessages.push({type:event.data.type,error:event.data.error})); this.addEventListener("error", event => window.workerMessages.push({error:event.message})); }
      };
      window.commandCalls = [];
      window.clipboardWrites = [];
      window.toasts = [];
      window.failCommand = "";
      window.failOpen = false;
      window.holdCopy = false;
      window.patchText = "--- a/example.js\\n+++ b/example.js\\n@@ -1 +1 @@\\n-const value = 1;\\n+const value = 2;\\n";
      class Boundary extends React.Component {
        state = { failed: false };
        static getDerivedStateFromError() { return { failed: true }; }
        componentDidCatch(error) { window.mountErrors.push(String(error)); console.error("Review mount:", String(error)); }
        render() { return this.state.failed ? React.createElement("p", {role:"alert"}, "Mount failed") : this.props.children; }
      }
      const Review = await loadTrustedComponent(await (await fetch("/review.js")).text());
      const root = createRoot(document.getElementById("panel").attachShadow({mode:"open"}));
      let sequence = 0;
      const renderReview = (data, mode = "light", fresh = true, slot = "yomni.ui.panel") => {
        const colors=mode === "dark" ? {page:"#18181b",card:"#222225",ink:"#e4e4e7",muted:"#9a9aa2",line:"#343438",soft:"#2a2a30"} : {page:"#ffffff",card:"#f8f9fb",ink:"#242831",muted:"#747b87",line:"#e3e6eb",soft:"#f0f3f7"};
        for(const [key,value] of Object.entries(colors)) document.getElementById("panel").style.setProperty("--yomni-"+key,value);
        if(fresh) sequence++;root.render(
        React.createElement(Boundary, {key: sequence}, React.createElement(Review, {
          snapshot: {locale:window.reviewLocale ?? "zh-CN", slot, view:{title:"变更审查",children:[],data}, theme:{mode}},
          active:true,
          api:{toast:{show:async(input)=>{window.toasts.push(input);return {id:"toast",close:async()=>{}};}},
          command:{onChanged:()=>()=>{},isAvailable:async()=>window.fileAvailable !== false,execute:async(id,input)=>{
            window.commandCalls.push({id,input});
            if(id === "yomni.files.open") {if(window.failOpen) throw Error("Open failed");return {opened:true};}
            if(id === window.failCommand) throw Error("Operation failed");
            if(id === "yomni.git.review.patch") return {patch:window.patchText};
            if(id === "yomni.clipboard.write") {if(window.holdCopy) await new Promise(resolve=>window.finishCopy=resolve);window.clipboardWrites.push(input.text);return;}
            if(id === "yomni.git.review.load" && window.scopeFixtures) {
              if(window.delayScope) await new Promise(resolve=>setTimeout(resolve,window.delayScope));
              return structuredClone(window.scopeFixtures[input.scope.kind]);
            }
            if(id === "yomni.git.review.load" && window.scopeResult) return window.scopeResult;
            return data;
          }}}
        }))
      );
      };
      window.mountReview = (data,mode) => renderReview(data,mode);
      window.updateReview = (data,mode) => renderReview(data,mode,false);
      window.mountTurnCard = (data,mode) => renderReview(data,mode,true,"message");
      window.mountReady = true;
    `,
  },
  bundle: true,
  loader: {
    ".css": "text",
    ".woff": "dataurl",
    ".woff2": "dataurl",
    ".ttf": "dataurl",
  },
  platform: "browser",
  format: "esm",
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const panelStyles = await readFile(
  "../../packages/ui-runtime/src/features/panels/panels.css",
  "utf8",
);
const scrollbarStyles = await readFile(
  "../../packages/ui/src/scroll-area.css",
  "utf8",
);
const html =
  `<!doctype html><meta charset="utf-8"><style>${scrollbarStyles}.yomni-panel-dock-content{padding:12px;box-sizing:border-box}${panelStyles}</style>` +
  '<div class="yomni-panel-dock-content panel-content"><div id="panel" data-host-plugin-panel="review" style="height:800px"></div></div><script type="module" src="/harness.js"></script>';
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/" ? "text/html; charset=utf-8" : "text/javascript",
  );
  response.end(
    request.url === "/"
      ? html
      : request.url === "/review.js"
        ? source
        : harness.outputFiles[0].contents,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...((process.env.YOMNI_TEST_BROWSER)
      ? { executablePath: (process.env.YOMNI_TEST_BROWSER) }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      console.error(message.text());
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.mountReady);
  assert.equal(
    await page.evaluate(() => "React" in window),
    false,
    "Do not mask missing imports with a global React",
  );
  // The public default applies to plain scroll containers, not only ScrollArea.
  await page.evaluate(() => {
    const area = document.createElement("div");
    area.id = "public-scroll-check";
    area.className = "yomni-scroll-area";
    area.style.cssText =
      "position:fixed;left:0;top:0;width:100px;height:100px;background:white;z-index:999";
    area.innerHTML = '<div style="height:1000px;width:1000px">Content</div>';
    document.body.append(area);
  });
  const publicScroll = page.locator("#public-scroll-check");
  await page.mouse.move(500, 500);
  const scrollStyle = (locator, pseudo, key) =>
    locator.evaluate(
      (node, { pseudo, key }) => getComputedStyle(node, pseudo)[key],
      { pseudo, key },
    );
  assert.equal(
    await scrollStyle(publicScroll, "::-webkit-scrollbar", "width"),
    "4px",
  );
  assert.equal(
    await scrollStyle(
      publicScroll,
      "::-webkit-scrollbar-thumb",
      "backgroundColor",
    ),
    "rgba(0, 0, 0, 0)",
  );
  await publicScroll.hover();
  assert.notEqual(
    await scrollStyle(
      publicScroll,
      "::-webkit-scrollbar-thumb",
      "backgroundColor",
    ),
    "rgba(0, 0, 0, 0)",
  );
  assert.equal(
    await scrollStyle(publicScroll, "::-webkit-scrollbar-button", "display"),
    "none",
  );
  await publicScroll.evaluate((node) => {
    node.scrollTop = 500;
    node.scrollLeft = 300;
  });
  assert.equal(await publicScroll.evaluate((node) => node.scrollTop), 500);
  assert.equal(await publicScroll.evaluate((node) => node.scrollLeft), 300);
  await publicScroll.evaluate((node) => node.remove());
  const card = page.locator(".turn-changes");
  const preview = card.getByRole("button", { name: "预览页面", exact: true });
  const viewChanges = card.getByRole("button", { name: "查看变更", exact: true });
  const artifact = "todo/index.html";
  for (const { width, mode, narrow } of [
    { width: 480, mode: "light", narrow: false },
    { width: 320, mode: "dark", narrow: true },
  ]) {
    await page.evaluate(({ width, mode, artifact }) => {
      document.getElementById("panel").style.width = `${width}px`;
      window.mountTurnCard({
        runId: "todo-run",
        reviewScope: "todo-card",
        artifact,
        files: [{ path: artifact, added: 137, removed: 0 }],
        added: 137,
        removed: 0,
      }, mode);
    }, { width, mode, artifact });
    await expect(preview).toBeVisible();
    await expect(viewChanges).toBeVisible();
    const geometry = await card.evaluate((node) => {
      const rect = (selector) => node.querySelector(selector).getBoundingClientRect();
      const tile = rect(".turn-changes-icon");
      const title = rect(".turn-changes-open");
      const [previewButton, reviewButton] = node.querySelectorAll(".turn-changes-actions > button");
      const preview = previewButton.getBoundingClientRect();
      const review = reviewButton.getBoundingClientRect();
      const icon = rect(".turn-changes-actions svg");
      const label = previewButton.querySelector("span");
      const textRange = document.createRange();
      textRange.selectNodeContents(
        label ?? [...previewButton.childNodes].find((child) => child.nodeType === Node.TEXT_NODE),
      );
      const text = label?.getBoundingClientRect() ?? textRange.getBoundingClientRect();
      const center = (box) => box.top + box.height / 2;
      return {
        sharedAxis: Math.max(Math.abs(center(tile) - center(title)), Math.abs(center(preview) - center(review))),
        labelOffset: Math.abs(center(icon) - center(text)),
        iconGap: text.left - icon.right,
        belowTitle: preview.top >= title.bottom,
        actionAxis: Math.abs(center(tile) - center(preview)),
        contained: review.right < node.getBoundingClientRect().right,
      };
    });
    assert.ok(geometry.sharedAxis <= 1);
    assert.ok(geometry.labelOffset <= 1);
    assert.ok(geometry.iconGap >= 5);
    assert.ok(geometry.contained);
    if (narrow) assert.ok(geometry.belowTitle);
    else assert.ok(geometry.actionAxis <= 1);
    await card.screenshot({ path: join(artifacts, `turn-card-${mode}.png`) });
  }
  await preview.hover();
  await expect(card.locator(".turn-changes-summary .turn-changes-counts")).toHaveCSS("opacity", "1");
  await preview.press("Enter");
  await expect.poll(() => page.evaluate(() => window.commandCalls.at(-1))).toEqual({
    id: "yomni.git.review.open",
    input: { runId: "todo-run", path: artifact, view: "preview" },
  });
  await viewChanges.click();
  await expect.poll(() => page.evaluate(() => window.commandCalls.at(-1))).toEqual({
    id: "yomni.git.review.open",
    input: { runId: "todo-run" },
  });
  for (const { width, mode } of [
    { width: 670, mode: "light" },
    { width: 320, mode: "dark" },
  ]) {
    await page.evaluate(({ width, mode }) => {
      document.getElementById("panel").style.width = `${width}px`;
      const paths = [
        "apps/desktop/plugin-packages/lock.json",
        "apps/desktop/tests/desktop/api-harness-roundtrip.e2e.mjs",
        "packages/contracts/src/model-profiles.ts",
      ];
      const files = Array.from({ length: 30 }, (_, index) => ({
        path: paths[index] ?? `src/changes/file-${index}.ts`,
        added: 12 + index,
        removed: index,
      }));
      window.mountTurnCard({
        runId: "multi-file-run",
        reviewScope: "multi-file-card",
        files,
        added: 795,
        removed: 435,
      }, mode);
    }, { width, mode });
    const rows = card.locator(".turn-changes-file");
    const toggle = card.getByRole("button", { name: "再显示 27 个文件" });
    await expect(page.locator("#panel .yomni-scope")).toHaveAttribute("data-theme", mode);
    await expect(rows).toHaveCount(3);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await page.mouse.move(2, 2);
    const layout = await card.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const files = Array.from(node.querySelectorAll(".turn-changes-file"));
      const button = node.querySelector("footer button");
      const label = document.createRange();
      label.selectNode(button.firstChild);
      return {
        rowHeight: files[0].getBoundingClientRect().height,
        rowFont: getComputedStyle(files[0]).fontSize,
        toggleFont: getComputedStyle(button).fontSize,
        actionFont: getComputedStyle(node.querySelector(".turn-changes-actions button:last-child")).fontSize,
        labelLeft: label.getBoundingClientRect().left,
        pathsLeft: files.map((file) => file.querySelector(".yomni-file-type-icon").getBoundingClientRect().left),
        countsRight: files.map((file) => file.querySelector(".turn-changes-counts").getBoundingClientRect().right),
        reviewRight: node.querySelector(".turn-changes-actions button:last-child").getBoundingClientRect().right,
        cardRight: bounds.right,
      };
    });
    await card.screenshot({ path: join(artifacts, `turn-card-multiple-${mode}.png`) });
    assert.ok(layout.pathsLeft.every((left) => Math.abs(left - layout.labelLeft) <= 1), JSON.stringify(layout));
    assert.ok(layout.countsRight.every((right) => Math.abs(right - layout.reviewRight) <= 1), JSON.stringify(layout));
    assert.ok(layout.reviewRight < layout.cardRight, JSON.stringify(layout));
    assert.ok(layout.rowHeight >= 36 && Number.parseFloat(layout.rowFont) >= 14, JSON.stringify(layout));
    assert.equal(layout.rowFont, layout.toggleFont);
    assert.equal(layout.actionFont, "13px");

    const header = card.locator(".turn-changes-header");
    const summary = card.locator(".turn-changes-open");
    const switcher=card.locator(".yomni-layout-toggle");
    await switcher.click();
    await expect(card.locator(".turn-changes-files")).toHaveAttribute("data-layout","grid");
    await expect(card.locator(".yomni-change-meter").first()).toBeVisible();
    await card.screenshot({path:join(artifacts,"grid-"+mode+".png")});
    await switcher.press("Enter");
    await expect(card.locator(".turn-changes-files")).toHaveAttribute("data-layout","list");
    await page.mouse.move(2,2); await page.waitForTimeout(250);
    const totals = summary.locator(".turn-changes-counts");
    const headerFace = await header.evaluate((node) => getComputedStyle(node).backgroundColor);
    const buttonFace = (button) => scrollStyle(button, "::before", "backgroundColor");
    const reviewFace = await buttonFace(viewChanges);
    await expect(totals).toHaveCSS("opacity", "1");
    await header.hover({ position: { x: 3, y: 3 } });
    await expect(totals).toHaveCSS("opacity", "1");
    await expect(header).not.toHaveCSS("background-color", headerFace);
    assert.equal(await buttonFace(summary), "rgba(0, 0, 0, 0)");
    assert.equal(await buttonFace(viewChanges), reviewFace);
    await card.screenshot({
      path: join(artifacts, `turn-card-hover-${mode}.png`),
      animations: "disabled",
    });
    await viewChanges.hover();
    await expect.poll(() => buttonFace(viewChanges)).not.toBe(reviewFace);
    await header.click({ position: { x: 3, y: 3 } });
    await expect.poll(() => page.evaluate(() => window.commandCalls.at(-1))).toEqual({
      id: "yomni.git.review.open",
      input: { runId: "multi-file-run" },
    });
    await page.mouse.move(2, 2);
    await expect(header).toHaveCSS("background-color", headerFace);
    await expect(totals).toHaveCSS("opacity", "1");

    const row = rows.first();
    const rest = await buttonFace(rows.nth(1));
    await expect.poll(() => buttonFace(row)).toBe(rest);
    await row.hover();
    await expect.poll(() => buttonFace(row)).not.toBe(rest);
    assert.equal(await buttonFace(rows.nth(1)), rest);
    assert.equal((await row.boundingBox()).height, layout.rowHeight);
    await page.keyboard.press("Escape");
    await page.mouse.move(2, 2);
    await expect.poll(() => buttonFace(row)).toBe(rest);

    await summary.focus();
    await page.keyboard.press("Tab");
    await expect(switcher).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(viewChanges).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(summary).toBeFocused();
    await expect(header).not.toHaveCSS("background-color", headerFace);
    await expect(summary).toHaveAccessibleName(/795.*435/);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(row).toBeFocused();
    await expect.poll(() => buttonFace(row)).not.toBe(rest);
    await page.keyboard.press("Escape");

    await toggle.click();
    await expect(rows).toHaveCount(30);
    const collapse = card.locator("footer button");
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await collapse.press("Enter");
    await expect(rows).toHaveCount(3);
    await expect(toggle).toBeFocused();
    await viewChanges.click();
    await expect.poll(() => page.evaluate(() => window.commandCalls.at(-1))).toEqual({
      id: "yomni.git.review.open",
      input: { runId: "multi-file-run" },
    });
  }
  await page.evaluate(() => document.getElementById("panel").style.removeProperty("width"));
  const diffMode = page.getByRole("button", { name: "对比模式", exact: true });
  const chooseMode = async (mode) => {
    for (
      let i = 0;
      i < 3 && (await diffMode.getAttribute("data-mode")) !== mode;
      i++
    )
      await diffMode.click();
    await expect(diffMode).toHaveAttribute("data-mode", mode);
  };
  const empty = {
    mode: "workspace",
    runId: "",
    files: [],
    added: 0,
    removed: 0,
  };
  for (const mode of ["light", "dark"]) {
    await page.evaluate(({ empty, mode }) => window.mountReview(empty, mode), {
      empty,
      mode,
    });
    await expect(page.getByText("暂无变更", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "刷新", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: join(artifacts, `empty-${mode}.png`) });
  }
  for (const mode of ["light", "dark"]) {
    for (const [status, before, after] of [
      ["added", "", "const added = true;"],
      ["modified", "const value = 1;", "const value = 2;"],
      ["deleted", "const removed = true;", ""],
    ]) {
      const file = {
        path: "example.js",
        status,
        before,
        after,
        added: after ? 1 : 0,
        removed: before ? 1 : 0,
      };
      await page.evaluate(({ data, mode }) => window.mountReview(data, mode), {
        data: { ...empty, files: [file], overview: [file], selected: file },
        mode,
      });
      await expect(diffMode).toHaveAttribute("data-mode", "auto");
      await expect(diffMode).toHaveText("");
      await expect(page.locator(".review-heading")).toHaveCSS(
        "border-radius",
        "999px",
      );
      await expect(page.locator(".review-tools")).toHaveCSS(
        "border-radius",
        "999px",
      );
      await expect(page.locator(".review-columns")).toHaveCount(0);
      await expect(page.locator(".review-files")).toBeVisible();
      await expect(page.locator('.review-files [role="treeitem"]')).toHaveCount(
        1,
      );
      const fileList = page.getByRole("button", {
        name: "文件列表",
        exact: true,
      });
      await fileList.click();
      await expect(page.locator(".review-files")).toHaveCount(0);
      await fileList.click();
      await expect(page.locator(".review-files")).toBeVisible();
      await expect(page.locator(".review-pagination")).toHaveCount(0);
      const diff = page.locator("diffs-container");
      await expect(diff.locator("[data-content]").first()).toBeVisible();
      await expect(diff.locator("[data-content]")).toContainText(
        status === "deleted"
          ? [before]
          : status === "added"
            ? [after]
            : [before, after],
      );
      if (status !== "modified") {
        await expect(
          diff
            .locator(
              status === "added"
                ? '[data-line-type="change-addition"]'
                : '[data-line-type="change-deletion"]',
            )
            .first(),
        ).toBeVisible();
      }
      await chooseMode("split");
      if (status === "modified") {
        await expect(diff.locator('pre[data-diff-type="split"]')).toBeVisible();
        const left = diff.locator("[data-deletions] [data-content]");
        const right = diff.locator("[data-additions] [data-content]");
        await expect(left).toContainText(before);
        await expect(right).toContainText(after);
        const a = await left.boundingBox(),
          b = await right.boundingBox();
        assert.ok(a && b && b.x > a.x && Math.abs(a.y - b.y) < 4);
      }
      await page.screenshot({
        path: join(artifacts, `code-${status}-${mode}.png`),
      });
    }
  }
  // Single-file navigation uses the same narrow-panel default and manual override.
  const singleNavigationFile = {
    path: "single.md",
    status: "added",
    before: "",
    after: "one",
    added: 1,
    removed: 0,
  };
  await page.setViewportSize({ width: 600, height: 900 });
  await page.evaluate(
    ({ empty, file }) =>
      window.mountReview({
        ...empty,
        files: [file],
        overview: [file],
        selected: file,
      }),
    { empty, file: singleNavigationFile },
  );
  const singleFileList = page.getByRole("button", {
    name: "文件列表",
    exact: true,
  });
  await expect(singleFileList).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".review-files")).toHaveCount(0);
  await singleFileList.click();
  await expect(page.locator(".review-files")).toBeVisible();
  await expect(page.locator('.review-files [role="treeitem"]')).toHaveCount(1);
  await singleFileList.click();
  await expect(page.locator(".review-files")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  const additionsOnly = {
    path: "existing.js",
    status: "modified",
    before: "const kept = 1;",
    after: "const kept = 1;\nconst added = 2;",
    added: 1,
    removed: 0,
  };
  await page.evaluate((data) => window.mountReview(data), {
    ...empty,
    files: [additionsOnly],
    selected: additionsOnly,
  });
  await expect(
    page.locator('.review-retained:not([inert]) pre[data-diff-type="split"]'),
  ).toHaveCount(0);
  await expect(
    page.locator(".review-retained:not([inert]) [data-content]"),
  ).toContainText("const added = 2;");
  // Exercise both precompiled grammars through the shipped worker. Plaintext
  // can appear before it responds, so verify the final colored code as well.
  for (const [path, line, keyword] of [
    ["types.ts", "type Value = { title: string };", "type"],
    ["greeting.tsx", "const view = <div title={name}>Hello</div>;", "div"],
  ]) {
    const file = { ...additionsOnly, path, after: additionsOnly.before + "\n" + line };
    await page.evaluate((data) => window.mountReview(data), {
      ...empty,
      files: [file],
      selected: file,
    });
    const code = page
      .locator(".review-retained:not([inert]) diffs-container [data-line]")
      .filter({ hasText: line })
      .first();
    await expect(code).toBeVisible();
    await expect
      .poll(() =>
        code.evaluate(
          (node, expected) =>
            [...node.querySelectorAll("span")].some(
              (token) =>
                token.textContent.trim() === expected &&
                getComputedStyle(token).color !== getComputedStyle(node).color,
            ),
          keyword,
        ),
      )
      .toBe(true);
  }
  const beforeHtml = Array.from(
    { length: 70 },
    (_, i) => `<div class="row">Existing line ${i + 1}</div>`,
  );
  const visualFiles = [
    {
      path: "app.js",
      status: "modified",
      before: "const enabled = false;",
      after: "const enabled = false;\nfunction selectAll() { return true; }",
      added: 1,
      removed: 0,
    },
    {
      path: "index.html",
      status: "modified",
      before: beforeHtml.join("\n"),
      after: [
        ...beforeHtml.slice(0, 48),
        '<button type="button" class="filter">多选</button>',
        '<div class="selection-bar">已选 0 项</div>',
        ...beforeHtml.slice(48),
      ].join("\n"),
      added: 2,
      removed: 0,
    },
    {
      path: "README.md",
      status: "modified",
      before: "# Todo",
      after: "# Todo\n支持多选",
      added: 1,
      removed: 0,
    },
    {
      path: "styles.css",
      status: "modified",
      before: ".row { display: flex; }",
      after: ".row { display: flex; }\n.selection-bar { gap: 8px; }",
      added: 1,
      removed: 0,
    },
  ];
  for (const theme of ["light", "dark"]) {
    await page.evaluate(({ data, theme }) => window.mountReview(data, theme), {
      data: {
        ...empty,
        git: { commits: [], branches: [], currentBranch: "main" },
        scope: { kind: "turn" },
        mode: "turn",
        added: 5,
        removed: 0,
        files: visualFiles,
        overview: visualFiles,
        selected: visualFiles[1],
      },
      theme,
    });
    for (const path of ["app.js", "README.md", "styles.css"])
      await page
        .locator(`.review-section[data-file="${path}"]`)
        .getByRole("button", { name: /^(展开|折叠)$/, exact: true })
        .click();
    await expect(page.locator(".review-columns")).toHaveCount(0);
    await page.screenshot({
      path: join(artifacts, `reference-four-files-${theme}.png`),
    });
  }
  // Windows working-tree files retain CRLF; diff positions must use editor coordinates.
  const windowsFile = {
    path: "windows.js",
    status: "modified",
    before: "const old = 1;\r\n".repeat(30),
    after: "const next = 2;\r\n".repeat(35),
    added: 35,
    removed: 30,
  };
  await page.evaluate((file) => {
    const git = {
      commits: [
        {
          ref: "commit-ref",
          label: "Update docs",
          date: "2026-10-17T00:00:00Z",
        },
      ],
      branches: [
        { ref: "refs/heads/main", label: "main" },
        { ref: "refs/heads/topic", label: "topic" },
      ],
      currentBranch: "main",
    };
    window.scopeResult = {
      mode: "workspace",
      scope: { kind: "uncommitted" },
      git,
      files: [file],
      overview: [file],
      selected: file,
      added: 35,
      removed: 30,
    };
    window.mountReview({ ...window.scopeResult, scope: { kind: "turn" } });
  }, windowsFile);
  const scopeTrigger = page.getByRole("button", {
    name: "审查范围",
    exact: true,
  });
  await page.mouse.move(0, 0);
  const idleScopeBackground = await scopeTrigger.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  await scopeTrigger.hover();
  const shellBounds = await page.locator(".review-heading").boundingBox();
  const triggerBounds = await scopeTrigger.boundingBox();
  assert.ok(
    Math.abs(
      triggerBounds.x - shellBounds.x - (triggerBounds.y - shellBounds.y),
    ) <= 1,
  );

  await expect.poll(() => scopeTrigger.evaluate(node=>getComputedStyle(node).backgroundColor)).not.toBe(idleScopeBackground);
  await scopeTrigger.click();
  await page.getByRole("menuitem", { name: "提交", exact: true }).hover();
  await expect(
    page.getByRole("menuitem", { name: /Update docs/ }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: /Update docs/ }).click();
  await expect
    .poll(() => page.evaluate(() => window.commandCalls.at(-1)?.input.scope))
    .toEqual({ kind: "commit", ref: "commit-ref" });
  await scopeTrigger.click();
  await page.keyboard.press("Escape");
  await expect(scopeTrigger).toHaveAttribute("aria-expanded", "false");
  await scopeTrigger.click();
  await page.locator(".review-total").first().click();
  await expect(scopeTrigger).toHaveAttribute("aria-expanded", "false");
  await scopeTrigger.click();

  await page.getByRole("menuitem", { name: "未提交", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "审查范围", exact: true }),
  ).toHaveCSS("border-radius", "999px");
  await expect(
    page.getByRole("button", { name: "审查范围", exact: true }),
  ).toContainText("未提交");
  await expect(
    page.locator('.review-retained:not([inert]) pre[data-diff-type="split"]'),
  ).toBeVisible();
  await expect(
    page.locator(
      ".review-retained:not([inert]) [data-additions] [data-content]",
    ),
  ).toContainText("const next = 2;");
  await page.getByRole("button", { name: "对比模式", exact: true }).click();
  await expect(
    page.locator('.review-retained:not([inert]) pre[data-diff-type="split"]'),
  ).toHaveCount(0);
  await expect(
    page.locator(".review-retained:not([inert]) [data-content]"),
  ).toContainText("const next = 2;");
  assert.deepEqual(await page.evaluate(() => window.mountErrors), []);
  await page.evaluate(() => {
    window.scopeResult = {
      ...window.scopeResult,
      scope: { kind: "branch", ref: "refs/heads/topic" },
    };
    window.mountReview(window.scopeResult);
  });
  const branchTrigger = page.getByRole("button", {
    name: "选择目标分支",
    exact: true,
  });
  await branchTrigger.click();
  await page
    .getByRole("textbox", { name: "搜索分支", exact: true })
    .fill("top");
  await expect(
    page.getByRole("menuitem", { name: "main", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "topic", exact: true }),
  ).toBeVisible();
  assert.equal(
    await page
      .getByRole("menuitem", { name: "topic", exact: true })
      .evaluate((node) => node.getRootNode() instanceof ShadowRoot),
    true,
  );
  await page.getByRole("menuitem", { name: "topic", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.commandCalls.at(-1)?.input.scope))
    .toEqual({ kind: "branch", ref: "refs/heads/topic" });
  await page.evaluate(() => (window.scopeResult = undefined));
  for (const mode of ["light", "dark"]) {
    const markdownFile = {
      path: "help.md",
      status: "added",
      before: "",
      after:
        "# English Todo 使用帮助\n\n- 打开 `index.html`\n[页面](https://example.com)\n",
      added: 4,
      removed: 0,
    };
    await page.evaluate(
      ({ file, mode }) =>
        window.mountReview(
          {
            mode: "workspace",
            files: [file],
            overview: [file],
            selected: file,
            added: 4,
            removed: 0,
          },
          mode,
        ),
      { file: markdownFile, mode },
    );
    const title = page
      .locator("[data-content] [data-line]")
      .filter({ hasText: "# English Todo 使用帮助" });
    await expect(title).toBeVisible();
    await expect(title.locator("span").first()).toBeVisible();
    await expect(
      page.locator(".review-retained:not([inert]) [data-content]"),
    ).toContainText("[页面](https://example.com)");
    await page.screenshot({
      path: join(artifacts, `markdown-source-${mode}.png`),
    });
  }
  const many = ["first.js", "second.js"].map((path) => ({
    path,
    status: "modified",
    before: "const previous = true;",
    after: Array.from(
      { length: 100 },
      (_, i) => `const value${i} = ${i};`,
    ).join("\n"),
    added: 100,
    removed: 1,
  }));
  await page.evaluate((data) => window.mountReview(data), {
    ...empty,
    files: many,
    overview: many,
    selected: many[0],
  });
  await expect(page.locator(".review-files")).toBeVisible();
  const readsBeforeNavigation = await page.evaluate(
    () =>
      window.commandCalls.filter((call) => call.id === "yomni.git.review.load")
        .length,
  );
  await page
    .locator(".review-files")
    .getByRole("treeitem", { name: /second\.js/ })
    .click();
  await expect(
    page.locator(".review-files").getByRole("treeitem", { name: /second\.js/ }),
  ).toHaveAttribute("aria-selected", "true");
  await page
    .locator(".review-files")
    .getByRole("treeitem", { name: /first\.js/ })
    .click();
  assert.equal(
    await page.evaluate(
      () =>
        window.commandCalls.filter((call) => call.id === "yomni.git.review.load")
          .length,
    ),
    readsBeforeNavigation,
    "Navigating preloaded review files must not rerun the review command",
  );
  await expect(page.locator(".review-search")).toHaveCSS("height", "30px");
  await expect(
    page.locator('.review-files [role="treeitem"]').first(),
  ).toHaveCSS("height", "30px");
  await expect(page.locator(".review-total").first()).toHaveCSS(
    "font-size",
    "13px",
  );
  await expect(
    page.locator('.review-files [data-item-section="decoration"]').first(),
  ).toHaveCSS("font-size", "13px");

  assert.equal(
    await scrollStyle(
      page.locator(".review-retained:not([inert]) .review-main"),
      "::-webkit-scrollbar",
      "width",
    ),
    "4px",
  );
  assert.equal(
    await scrollStyle(
      page.locator(".review-files"),
      "::-webkit-scrollbar",
      "width",
    ),
    "4px",
  );
  assert.equal(
    await scrollStyle(
      page.locator("diffs-container pre").first(),
      "::-webkit-scrollbar",
      "height",
    ),
    "4px",
  );

  await expect(page.locator(".review-pagination")).toHaveCount(0);
  await expect(page.locator(".review-section")).toHaveCount(2);
  await expect(page.locator(".review-section .review-diff").first()).toHaveCSS(
    "max-height",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "overview.png") });
  await page.mouse.move(0, 0);
  const heading = page.locator(".review-file-heading").first();
  const collapse = heading.locator(".review-file-collapse");
  await expect(collapse).toHaveCSS("opacity", "0");
  await heading.hover();
  await expect(collapse).toHaveCSS("opacity", "1");
  await collapse.hover();
  await expect(collapse).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await heading.click({ position: { x: 300, y: 15 } });
  await expect(collapse).toHaveAttribute("aria-expanded", "false");
  await heading.click({ position: { x: 300, y: 15 } });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await collapse.click();
  await expect(collapse).toHaveAttribute("aria-expanded", "false");
  await page.mouse.move(0, 0);
  await expect(collapse).toHaveCSS("opacity", "0");
  await collapse.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(collapse).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(collapse).toHaveCSS("opacity", "0");
  await heading.hover();
  await collapse.click();
  await page.mouse.move(0, 0);
  const centerY = async (locator) => {
    const box = await locator.boundingBox();
    return box.y + box.height / 2;
  };
  assert.ok(
    Math.abs(
      (await centerY(heading.locator("svg").first())) -
        (await centerY(collapse)),
    ) < 1,
  );
  const toolbar = page.locator(".review-toolbar");
  assert.ok(
    Math.abs(
      (await centerY(toolbar)) -
        (await centerY(page.locator(".review-heading"))),
    ) < 1,
  );
  assert.ok(
    Math.abs(
      (await centerY(toolbar)) - (await centerY(page.locator(".review-tools"))),
    ) < 1,
  );
  await expect(page.locator(".review-heading")).toHaveCSS("height", "32px");
  await expect(page.locator(".panel-content")).toHaveCSS("padding-top", "0px");
  const outer = await page.locator(".panel-content").boundingBox();
  const bar = await toolbar.boundingBox();
  const pill = await page.locator(".review-heading").boundingBox();
  assert.ok(
    Math.abs(pill.y - outer.y - (bar.y + bar.height - pill.y - pill.height)) <=
      1,
  );

  assert.ok(
    (await collapse.boundingBox()).x >
      (await heading.locator("svg").first().boundingBox()).x,
  );
  await expect(page.locator(".cm-editor")).toHaveCount(0);
  await expect(page.locator(".review-files file-tree-container")).toBeVisible();
  // Opening a summary file in an already mounted overview must expand and align it.
  const target = page.locator('.review-section[data-file="second.js"]');
  await target
    .getByRole("button", { name: /^(展开|折叠)$/, exact: true })
    .click();
  await page.evaluate((data) => window.updateReview(data), {
    ...empty,
    files: many,
    overview: many,
    selected: many[1],
  });
  await expect(
    target.getByRole("button", { name: /^(展开|折叠)$/, exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(() =>
      page
        .locator(".review-retained:not([inert]) .review-main")
        .evaluate((node) => node.scrollTop),
    )
    .toBeGreaterThan(100);
  await expect
    .poll(async () =>
      Math.abs(
        (await target.boundingBox()).y -
          (
            await page
              .locator(".review-retained:not([inert]) .review-main")
              .boundingBox()
          ).y,
      ),
    )
    .toBeLessThan(4);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  const navigation = page.locator(".review-files");
  const separator = page.getByRole("separator", { name: "调整文件列表宽度" });
  const initial = (await navigation.boundingBox()).width;
  const handle = await separator.boundingBox();
  await page.mouse.move(handle.x + 4, handle.y + 80);
  await page.mouse.down();
  await page.mouse.move(handle.x - 60, handle.y + 80);
  await page.mouse.up();
  await expect
    .poll(async () => (await navigation.boundingBox()).width)
    .toBeGreaterThan(initial + 40);
  await separator.focus();
  await page.keyboard.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "160");
  await page.setViewportSize({ width: 600, height: 900 });
  await page.evaluate((data) => window.mountReview(data), {
    ...empty,
    files: many,
    selected: many[0],
  });
  await expect(page.locator(".review-files")).toHaveCount(0);
  await expect(
    page.locator('.review-retained:not([inert]) pre[data-diff-type="split"]'),
  ).toHaveCount(1);
  await chooseMode("unified");
  await expect(
    page.locator('.review-retained:not([inert]) pre[data-diff-type="split"]'),
  ).toHaveCount(0);
  await expect(page.locator(".review-pagination")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "narrow.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  const copyFile = {
    path: "example.js",
    status: "modified",
    before: "const value = 1;",
    after: "const value = 2;",
    added: 1,
    removed: 1,
  };
  await page.evaluate((data) => window.mountReview(data), {
    ...empty,
    git: { commits: [], branches: [], currentBranch: "main" },
    files: [copyFile],
    selected: copyFile,
  });
  await page.getByRole("button", { name: "查看选项", exact: true }).click();
  await expect(
    page.getByRole("menu", { name: "查看选项", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".yomni-popover-morph").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "shared-options-menu.png") });
  await page
    .getByRole("menuitem", { name: "复制 git apply 命令", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.toasts))
    .toEqual([{ text: "命令已复制", level: "success" }]);
  await expect(page.getByText("命令已复制", { exact: true })).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.clipboardWrites), [
    await page.evaluate(
      () => `git apply <<'YOMNI_PATCH'\n${window.patchText}\nYOMNI_PATCH`,
    ),
  ]);
  await page.evaluate(() => {
    window.failCommand = "yomni.clipboard.write";
  });
  await page.getByRole("button", { name: "查看选项", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "复制 git apply 命令", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.toasts.at(-1)))
    .toEqual({ text: "无法复制命令", level: "error" });
  assert.equal(await page.evaluate(() => window.clipboardWrites.length), 1);
  await page.evaluate(() => {
    window.toasts = [];
    window.failCommand = "yomni.git.review.load";
  });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.toasts.length)).toBe(1);
  assert.equal(await page.evaluate(() => window.toasts[0].level), "error");
  await page.evaluate(() => {
    window.toasts = [];
    window.failCommand = "";
    window.failOpen = true;
  });
  await page.getByRole("button", { name: "打开文件", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.toasts))
    .toEqual([{ text: "无法打开文件，请检查文件查看器", level: "error" }]);
  assert.deepEqual(await page.evaluate(() => window.commandCalls.at(-1)), {
    id: "yomni.files.open",
    input: { path: "example.js" },
  });
  await page.evaluate(
    (data) => {
      window.fileAvailable = false;
      window.mountReview(data);
    },
    {
      ...empty,
      git: { commits: [], branches: [], currentBranch: "main" },
      files: [copyFile],
      selected: copyFile,
    },
  );
  await expect(
    page.getByRole("button", { name: "打开文件", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(
    (data) => {
      window.fileAvailable = true;
      window.mountReview(data);
    },
    {
      ...empty,
      git: { commits: [], branches: [], currentBranch: "main" },
      files: [copyFile],
      selected: copyFile,
    },
  );
  await expect(
    page.getByRole("button", { name: "打开文件", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.toasts = [];
    window.failOpen = false;
    window.holdCopy = true;
  });
  await page.getByRole("button", { name: "查看选项", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "复制 git apply 命令", exact: true })
    .click();
  await page.waitForFunction(() => typeof window.finishCopy === "function");
  await page.evaluate((data) => window.mountReview(data), empty);
  await expect(page.getByText("暂无变更", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.finishCopy();
    window.holdCopy = false;
  });
  await expect
    .poll(() => page.evaluate(() => window.clipboardWrites.length))
    .toBe(2);
  assert.deepEqual(
    await page.evaluate(() => window.toasts),
    [],
    "Closed panels must not emit late feedback",
  );
  for (const [path, after, selector] of [
    ["README.md", "# Mounted Markdown", ".review-markdown h1"],
    ["sample.html", "<h1>Mounted HTML</h1>", ".review-rendered iframe"],
  ]) {
    const file = {
      path,
      status: "added",
      before: "",
      after,
      added: 1,
      removed: 0,
    };
    await page.evaluate((data) => window.mountReview(data), {
      ...empty,
      files: [file],
      selected: file,
    });
    await page.getByRole("button", { name: "查看选项", exact: true }).click();
    await page.getByRole("button", { name: "预览", exact: true }).click();
    const preview = page.locator(selector).last();
    await expect(preview).toBeVisible();
    if (path.endsWith(".md"))
      await expect(preview).toHaveText("Mounted Markdown");
    else assert.equal(await preview.getAttribute("sandbox"), "");
    await page.screenshot({
      path: join(artifacts, path.endsWith(".md") ? "markdown.png" : "html.png"),
    });
  }
  await page.evaluate((data) => window.mountReview(data, "dark"), {
    ...empty,
    git: { commits: [], branches: [], currentBranch: "main" },
    files: [copyFile],
    overview: [copyFile],
    selected: copyFile,
  });
  await page.getByRole("button", { name: "查看选项", exact: true }).click();
  await expect(page.locator(".yomni-popover-morph").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  const popup = page.locator(".yomni-popover-morph").last();
  assert.notEqual(
    await popup.evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  await page.screenshot({
    path: join(artifacts, "shared-options-menu-dark.png"),
  });
  assert.deepEqual(errors, []);
  for (const [locale, expected] of [
    ["en-AU", "No changes"],
    ["fr-CA", "No changes"],
    ["zh-HK", "暂无变更"],
  ]) {
    await page.evaluate(
      ({ locale, empty }) => {
        window.reviewLocale = locale;
        window.mountReview(empty);
      },
      { locale, empty },
    );
    await expect(page.getByText(expected, { exact: true })).toBeVisible();
  }
  await page.evaluate((empty) => {
    window.reviewLocale = "zh-CN";
    window.mountReview({
      ...empty,
      error:
        "Error invoking remote method 'plugins:host-panel-call': ORIGINAL_DETAIL",
    });
  }, empty);
  await expect(page.getByRole("alert")).toHaveText("无法加载变更");
  await page.getByText("错误详情", { exact: true }).click();
  await expect(page.locator(".review-notice pre")).toContainText(
    "ORIGINAL_DETAIL",
  );
  // Public renderer options must still drive actual code output, not just toolbar state.
  const contextLines = Array.from(
    { length: 50 },
    (_, i) => `const value${i} = ${i};`,
  );
  const changed = [...contextLines];
  changed[25] = "const value25 = 999;";
  await page.evaluate(
    ({ before, after }) => {
      const file = {
        path: "options.js",
        status: "modified",
        before,
        after,
        added: 1,
        removed: 1,
      };
      window.mountReview({
        mode: "workspace",
        files: [file],
        selected: file,
        added: 1,
        removed: 1,
      });
    },
    { before: contextLines.join("\n"), after: changed.join("\n") },
  );
  await expect(
    page.locator("diffs-container [data-diff-span]").first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看选项", exact: true }).click();
  await page.getByRole("menuitem", { name: "词级差异", exact: true }).click();
  await expect(page.locator("diffs-container [data-diff-span]")).toHaveCount(0);
  // Replacing the word-diff engine must leave syntax coloring active.
  await expect.poll(() => page.locator("diffs-container [data-line]").evaluateAll(lines =>
    lines.some(line => [...line.querySelectorAll("span")].some(token =>
      token.textContent.trim() === "const" &&
      getComputedStyle(token).color !== getComputedStyle(line).color
    ))
  )).toBe(true);
  await expect(
    page.locator('diffs-container [data-content] [data-line="1"]'),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "显示完整文件", exact: true }).click();
  await expect(
    page.locator('diffs-container [data-content] [data-line="1"]').first(),
  ).toBeVisible();
  await page.evaluate(() => {
    const file = {
      path: "space.js",
      status: "modified",
      before: "const value = 1;\n",
      after: "const  value = 1;\n",
      added: 1,
      removed: 1,
    };
    window.mountReview({
      mode: "workspace",
      files: [file],
      selected: file,
      added: 1,
      removed: 1,
    });
  });
  await expect(
    page.locator('diffs-container [data-line-type="change-addition"]').first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看选项", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "忽略空白差异", exact: true })
    .click();
  await expect(
    page.locator('diffs-container [data-line-type="change-addition"]'),
  ).toHaveCount(0);
  await page.evaluate(() => {
    const file = {
      path: "complex.txt",
      status: "modified",
      unavailable: "complex",
      before: "original content",
      after: "current content",
      added: 1,
      removed: 1,
    };
    window.mountReview({
      mode: "workspace",
      files: [file],
      selected: file,
      added: 1,
      removed: 1,
    });
  });
  await expect(
    page.locator(".review-source-fallback [data-content]"),
  ).toContainText(["original content", "current content"]);
  await expect(page.locator("diffs-container [data-diff]")).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.mountErrors), []);
  // Warm switches must restore both content and scope before the delayed
  // revalidation completes. Measure browser event -> committed DOM, not driver RPC.
  await page.evaluate(() => {
    const file = {
      path: "warm.js",
      status: "modified",
      added: 1,
      removed: 1,
      before: Array.from(
        { length: 600 },
        (_, i) => `const value${i} = ${i};`,
      ).join("\n"),
      after: Array.from(
        { length: 600 },
        (_, i) => `const value${i} = ${i + 1};`,
      ).join("\n"),
    };
    const workspace = {
      mode: "workspace",
      scope: { kind: "uncommitted" },
      files: [file],
      overview: [file],
      selected: file,
      added: 1,
      removed: 1,
      git: { branches: [], commits: [], currentBranch: "main" },
    };
    window.scopeFixtures = {
      uncommitted: workspace,
      turn: {
        ...workspace,
        mode: "turn",
        scope: { kind: "turn" },
        files: [],
        overview: [],
        selected: undefined,
      },
    };
    window.scopeResult = undefined;
    window.mountReview(workspace);
  });
  await expect(
    page
      .locator(".review-retained:not([inert]) diffs-container [data-content]")
      .first(),
  ).toContainText("const value");
  const warmTimes = [];
  for (let i = 0; i < 8; i++) {
    const kind = i % 2 === 0 ? "turn" : "uncommitted";
    await page.getByRole("button", { name: "审查范围", exact: true }).click();
    const option = page.getByRole("menuitem", {
      name: kind === "turn" ? "最近一轮" : "未提交",
      exact: true,
    });
    const elapsed = await option.evaluate(
      async (el, expected) => {
        const root = el.getRootNode();
        const button = root.querySelector(".review-scope-menu button");
        const start = performance.now();
        const done = new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (button.textContent.includes(expected)) {
              observer.disconnect();
              resolve(performance.now() - start);
            }
          });
          observer.observe(root, {
            subtree: true,
            childList: true,
            characterData: true,
          });
        });
        el.click();
        return done;
      },
      kind === "turn" ? "最近一轮" : "未提交",
    );
    if (i > 1) warmTimes.push(elapsed);
    if (kind === "uncommitted")
      await expect(
        page.locator('.review-retained:not([inert]) [data-file="warm.js"]'),
      ).toBeVisible();
    await page.evaluate(() => (window.delayScope = 120));
  }
  console.log(
    "Warm review scope event-to-DOM (ms):",
    JSON.stringify(warmTimes),
  );
  assert.ok(
    await page.evaluate(() =>
      window.workerMessages.some((message) => message.type === "success"),
    ),
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.workerMessages.filter((message) => message.error),
    ),
    [],
  );
  await (
    await import("node:fs/promises")
  ).writeFile(
    join(artifacts, "warm-performance.json"),
    JSON.stringify({ scopeCommitMs: warmTimes }),
  );
  console.log(
    "PASS: shipped review module mounts in light/dark mode and renders Markdown/HTML without a global React",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
