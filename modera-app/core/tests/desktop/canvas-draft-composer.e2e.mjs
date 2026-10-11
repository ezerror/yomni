import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const root = await mkdtemp(join(tmpdir(), "modera-canvas-draft-"));
const data = join(root, "profile"),
  project = join(root, "project");
const artifacts = resolve(
  "artifacts/desktop/canvas-drafts",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
await mkdir(data);
await mkdir(project);
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Canvas draft fixture",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
const requests = [];
let heldResponse;
let nativeComposerAttachmentId;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  requests.push(request);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  if (
    JSON.stringify(request.messages).includes(
      "NATIVE_COMPOSER_ATTACHMENT_QUESTION",
    )
  ) {
    const result = request.messages.find(
      (message) =>
        message.role === "tool" &&
        message.tool_call_id === "native-composer-file-read",
    );
    const delta = result
      ? { content: "NATIVE_COMPOSER_ATTACHMENT_COMPLETED" }
      : {
          tool_calls: [
            {
              index: 0,
              id: "native-composer-file-read",
              type: "function",
              function: {
                name: "attachment_read",
                arguments: JSON.stringify({
                  attachmentId: nativeComposerAttachmentId,
                }),
              },
            },
          ],
        };
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
    );
    return;
  }
  if (JSON.stringify(request.messages).includes("CANVAS_NATIVE_APPROVAL_")) {
    const mode = JSON.stringify(request.messages).includes(
      "CANVAS_NATIVE_APPROVAL_ALLOW",
    )
      ? "allow"
      : "deny";
    const result = request.messages.find(
      (message) =>
        message.role === "tool" &&
        message.tool_call_id === "canvas-native-write",
    );
    const delta = result
      ? { content: `CANVAS_NATIVE_APPROVAL_${mode.toUpperCase()}_COMPLETED` }
      : {
          tool_calls: [
            {
              index: 0,
              id: "canvas-native-write",
              type: "function",
              function: {
                name: "filesystem_create",
                arguments: JSON.stringify({
                  path: `canvas-approval-${mode}.txt`,
                  content: `Canvas approved ${mode}\n`,
                }),
              },
            },
          ],
        };
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
    );
    return;
  }
  if (JSON.stringify(request.messages).includes("CANVAS_NATIVE_INTERACTION_")) {
    const result = request.messages.find(
      (message) =>
        message.role === "tool" &&
        message.tool_call_id === "canvas-native-clarification",
    );
    const delta = result
      ? {
          content: JSON.parse(result.content).cancelled
            ? "CANVAS_NATIVE_INTERACTION_CANCELLED"
            : "CANVAS_NATIVE_INTERACTION_COMPLETED",
        }
      : {
          tool_calls: [
            {
              index: 0,
              id: "canvas-native-clarification",
              type: "function",
              function: {
                name: "ask_user_question",
                arguments: JSON.stringify({
                  question: "请确认本次画布任务的文件范围",
                  options: ["保留所有原文件", "仅新增文件"],
                  multiple: true,
                }),
              },
            },
          ],
        };
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
    );
    return;
  }
  if (
    ["BACKGROUND_RUNNING_QUESTION", "SNAPSHOT_CAPTURE_QUESTION"].some(
      (question) => JSON.stringify(request.messages).includes(question),
    )
  ) {
    heldResponse = res;
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Background work is running." } }] })}\n\n`,
    );
    return;
  }
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "ORIGINAL_ANSWER_EVIDENCE. The native conversation retains the complete answer." } }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application,
  stage = "launch";
const logs = [];
const edgeDiagnostics = [];
function materialPdf(text) {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}
async function materialDocx(text) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}
async function checkLongToolbar(page, frame, theme) {
  if (await page.locator(".native-detail-shell").isVisible())
    await page
      .getByRole("button", { name: "关闭会话详情", exact: true })
      .click();
  const picker = frame.locator(".cv-canvas-manager > button").first();
  const original = await picker.locator("span").textContent();
  const rename = async (title) => {
    await picker.click();
    await frame.getByRole("button", { name: "重命名", exact: true }).click();
    await frame
      .getByRole("textbox", { name: "画布名称", exact: true })
      .fill(title);
    await frame.getByRole("button", { name: "保存名称", exact: true }).click();
    await expect(picker).toContainText(title);
  };
  await rename(
    "这是用于验证长画布名称不会挤压新建搜索撤销按钮的画布名称".repeat(3),
  );
  const before = requests.length;
  for (const width of [800, 600]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(frame.locator(".cv-canvas-manager")).toBeVisible();
    await expect
      .poll(async () =>
        frame.locator(".cv-canvas-manager").evaluate((element) =>
          [...element.querySelectorAll(":scope > button")].every((button) => {
            const rect = button.getBoundingClientRect();
            return (
              rect.left >= 0 &&
              rect.right <= innerWidth &&
              rect.top >= 0 &&
              rect.bottom <= innerHeight &&
              rect.width >= 30
            );
          }),
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: join(artifacts, `canvas-long-toolbar-${theme}-${width}.png`),
    });
  }
  assert.equal(requests.length, before);
  await page.setViewportSize({ width: 1400, height: 900 });
  await rename(original);
  await writeFile(
    join(artifacts, `toolbar-${theme}-result.json`),
    JSON.stringify(
      {
        widths: [800, 600],
        theme,
        contained: true,
        originalTitleRestored: true,
        noModelRequest: true,
      },
      null,
      2,
    ),
  );
}
try {
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  application.process().stdout?.on("data", (chunk) => logs.push(String(chunk)));
  application.process().stderr?.on("data", (chunk) => logs.push(String(chunk)));
  application.on("console", (message) => logs.push(message.text()));
  let page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(20000);
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(application, page);
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Draft fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test", "test-draft"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await expect(page.locator(".workspace.new-conversation")).toBeVisible();
  await page.evaluate(async () => {
    for (const id of [
      "modera.interaction",
      "modera.canvas",
      "modera.filesystem",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const result = await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
      if (!result.ok) throw Error(JSON.stringify(result));
    }
  });
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  const iframe = page.locator(".composer-workbench-frame > iframe");
  await expect(iframe).toBeAttached();
  let frame = await (await iframe.elementHandle()).contentFrame();
  stage = "first-native-question";
  await page
    .locator(".workspace > .composer-with-accessory textarea")
    .fill("SOURCE_QUESTION_A");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".cv-turn")).toHaveCount(1);
  await expect(frame.locator(".cv-turn")).toContainText(
    "ORIGINAL_ANSWER_EVIDENCE",
  );
  stage = "light-long-canvas-toolbar";
  await checkLongToolbar(page, frame, "light");
  const changeToolbarTheme = async (mode) => {
    await page.evaluate(async (mode) => {
      const stored = JSON.parse(localStorage.getItem("modera.theme") || "{}");
      localStorage.setItem("modera.theme", JSON.stringify({ ...stored, mode }));
      document.documentElement.dataset.theme = mode;
      await window.modera.app.setTheme(mode);
      window.dispatchEvent(new Event("modera:theme-change"));
    }, mode);
    await expect
      .poll(async () => {
        try {
          return (await frame.evaluate(() => window.moderaPlugin.snapshot()))
            .theme.mode;
        } catch (error) {
          if (String(error).includes("Native composer frame hidden"))
            return "waiting";
          throw error;
        }
      })
      .toBe(mode);
  };
  stage = "dark-long-canvas-toolbar";
  await changeToolbarTheme("dark");
  await checkLongToolbar(page, frame, "dark");
  await changeToolbarTheme("light");
  stage = "native-node-single-and-double-click";
  const nodeInteractionRequests = requests.length;
  const firstQuestion = frame.locator(".cv-turn h3").first();
  await firstQuestion.click();
  await expect(frame.locator(".cv-turn.selected")).toHaveCount(1);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  assert.equal(requests.length, nodeInteractionRequests);
  await firstQuestion.dblclick();
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(page.locator(".native-detail-shell")).toContainText(
    "SOURCE_QUESTION_A",
  );
  await expect(page.locator(".native-detail-shell")).toContainText(
    "ORIGINAL_ANSWER_EVIDENCE",
  );
  await expect(frame.locator(".cv-turn")).toHaveCount(1);
  assert.equal(requests.length, nodeInteractionRequests);
  await page.screenshot({
    path: join(artifacts, "node-double-click-native-detail.png"),
  });
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await writeFile(
    join(artifacts, "node-click-interaction-result.json"),
    JSON.stringify(
      {
        singleClickSelectsOnly: true,
        doubleClickOpensNativeDetails: true,
        exactQuestionAndAnswer: true,
        noModelRequest: true,
        nodeCount: 1,
      },
      null,
      2,
    ),
  );
  await frame
    .getByRole("button", { name: "查看完整会话", exact: true })
    .first()
    .click();
  await expect(page.locator(".native-detail-shell textarea")).toBeVisible();
  await page.locator(".native-detail-shell textarea").fill("SOURCE_QUESTION_B");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".cv-turn")).toHaveCount(2);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  await page.getByRole("button", { name: "关闭会话详情" }).click();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await frame.locator(".react-flow__controls-fitview").click();
  stage = "structural-edge-scope";
  let structuralPoint,
    structuralGeometry = "",
    structuralStable = 0;
  await expect
    .poll(
      async () => {
        structuralPoint = await frame
          .locator(".react-flow__edge-path")
          .first()
          .evaluate(async (path) => {
            const viewport = document.querySelector(".react-flow__viewport"),
              transform = viewport?.getAttribute("style");
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            if (viewport?.getAttribute("style") !== transform) return null;
            const point = path.getPointAtLength(path.getTotalLength() / 2);
            const mapped = new DOMPoint(point.x, point.y).matrixTransform(
              path.getScreenCTM(),
            );
            if (
              document
                .elementFromPoint(mapped.x, mapped.y)
                ?.closest(".react-flow__edge") !==
              path.closest(".react-flow__edge")
            )
              return null;
            return { x: mapped.x, y: mapped.y };
          });
        const geometry = JSON.stringify(structuralPoint);
        structuralStable =
          structuralPoint && geometry === structuralGeometry
            ? structuralStable + 1
            : 0;
        structuralGeometry = geometry;
        return structuralStable;
      },
      { intervals: [100] },
    )
    .toBeGreaterThanOrEqual(3);
  const structuralBox = await iframe.boundingBox();
  const beforeStructural = requests.length;
  await page.mouse.click(
    structuralBox.x + structuralPoint.x,
    structuralBox.y + structuralPoint.y,
  );
  const structuralScope = frame.getByRole("combobox", {
    name: "引用范围",
    exact: true,
  });
  await expect(structuralScope).toHaveValue("full");
  await structuralScope.selectOption("node");
  await expect(structuralScope).toHaveValue("node");
  await frame
    .getByRole("button", { name: "恢复默认上下文", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .references.length,
    )
    .toBe(0);
  await expect(frame.locator(".cv-turn")).toHaveCount(2);
  assert.equal(requests.length, beforeStructural);
  const before = requests.length;
  const state = await frame.evaluate(() => window.moderaPlugin.snapshot());
  stage = "drag-to-inline-draft";
  const source = await frame
    .locator(".cv-turn .react-flow__handle-bottom")
    .last()
    .boundingBox();
  const canvas = await iframe.boundingBox();
  assert.ok(source && canvas);
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 150, canvas.y + 230, {
    steps: 20,
  });
  await page.mouse.up();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await expect(page.locator(".composer-workbench-slot textarea")).toBeVisible();
  assert.equal(requests.length, before);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  let draftBefore = await frame.evaluate(
    async () => (await window.moderaPlugin.snapshot()).view.data.drafts[0],
  );
  stage = "draft-execution-settings";
  const canvasSettingsBefore = await page.evaluate(() =>
    Object.entries(localStorage).filter(([key]) =>
      key.startsWith("modera.workbench.model.v1:"),
    ),
  );
  const canvasRolesBefore = await page.evaluate(() =>
    Object.entries(localStorage).filter(([key]) =>
      key.startsWith("modera.workbench.role.v1:"),
    ),
  );
  await page.getByRole("button", { name: "草稿执行设置", exact: true }).click();
  const settings = page.locator(".native-execution-settings");
  await expect(
    settings
      .locator("section")
      .filter({
        has: page.getByRole("heading", { name: "新会话目录", exact: true }),
      }),
  ).toContainText("尚未分配");
  await expect(settings).not.toContainText("当前会话目录");
  await expect(
    settings.getByLabel("草稿执行模型", { exact: true }),
  ).toContainText("当前草稿");
  const rolePicker = settings.getByRole("combobox", {
    name: "当前草稿角色",
    exact: true,
  });
  await expect(rolePicker).toBeEnabled();
  await rolePicker.selectOption({ label: "探索智能体" });
  const chosenRole = await rolePicker.inputValue();
  assert.ok(chosenRole);
  await rolePicker.selectOption("");
  await expect(rolePicker).toHaveValue("");
  await rolePicker.selectOption(chosenRole);
  await expect(rolePicker).toHaveValue(chosenRole);
  await settings.locator(".model-menu-trigger").click();
  await settings
    .locator(".model-menu-row")
    .filter({ hasText: "模型" })
    .first()
    .click();
  await settings
    .locator(".model-options")
    .getByRole("button", { name: "test-draft · Draft fixture", exact: true })
    .click();
  await expect(settings.locator(".selected-model")).toHaveText("test-draft");
  await settings
    .getByRole("button", { name: "采用画布默认模型", exact: true })
    .click();
  await expect(settings.locator(".selected-model")).toHaveText("test");
  await settings.locator(".model-menu-trigger").click();
  await settings
    .locator(".model-menu-row")
    .filter({ hasText: "模型" })
    .first()
    .click();
  await settings
    .locator(".model-options")
    .getByRole("button", { name: "test-draft · Draft fixture", exact: true })
    .click();
  await expect(settings.locator(".selected-model")).toHaveText("test-draft");
  assert.deepEqual(
    await page.evaluate(() =>
      Object.entries(localStorage).filter(([key]) =>
        key.startsWith("modera.workbench.model.v1:"),
      ),
    ),
    canvasSettingsBefore,
  );
  assert.deepEqual(
    await page.evaluate(() =>
      Object.entries(localStorage).filter(([key]) =>
        key.startsWith("modera.workbench.role.v1:"),
      ),
    ),
    canvasRolesBefore,
  );
  await page.screenshot({
    path: join(artifacts, "draft-execution-settings.png"),
  });
  await page.keyboard.press("Escape");
  const executionBefore = await page.evaluate((id) => {
    const key = Object.keys(localStorage).find(
      (key) =>
        key.startsWith("modera.composer.draft.v1:") && key.endsWith(`:${id}`),
    );
    return key ? JSON.parse(localStorage.getItem(key)).execution : undefined;
  }, draftBefore.id);
  assert.ok(executionBefore?.selection?.profileId);
  assert.equal(executionBefore.selection.model, "test-draft");
  assert.equal(executionBefore.roleId, chosenRole);
  stage = "draft-renderer-reload";
  await page
    .locator(".composer-workbench-slot textarea")
    .fill("PERSISTED_DRAFT_QUESTION");
  stage = "dragging-native-draft-slot";
  const beforeDragRequests = requests.length;
  let header,
    previousHeader = "",
    stableHeader = 0;
  await expect
    .poll(
      async () => {
        const hit = await frame
          .locator(".cv-draft > header")
          .evaluate(async (element) => {
            const before = element.getBoundingClientRect().toJSON();
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            const rect = element.getBoundingClientRect();
            return (
              JSON.stringify(before) === JSON.stringify(rect.toJSON()) &&
              element.contains(
                document.elementFromPoint(
                  rect.x + 40,
                  rect.y + rect.height / 2,
                ),
              )
            );
          });
        header = await frame.locator(".cv-draft > header").boundingBox();
        const signature = JSON.stringify(header);
        stableHeader =
          hit && header && signature === previousHeader ? stableHeader + 1 : 0;
        previousHeader = signature;
        return stableHeader;
      },
      { intervals: [100] },
    )
    .toBeGreaterThanOrEqual(3);
  const dragFrame = await iframe.boundingBox();
  assert.ok(header && dragFrame);
  const start = { x: header.x + 40, y: header.y + header.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 30, { steps: 8 });
  await expect(page.locator(".composer-workbench-slot")).toBeHidden();
  await page.mouse.up();
  await expect
    .poll(async () => {
      try {
        const current = (
          await frame.evaluate(() => window.moderaPlugin.snapshot())
        ).view.data.drafts[0];
        return (
          current.revision > draftBefore.revision &&
          (current.x !== draftBefore.x || current.y !== draftBefore.y)
        );
      } catch (error) {
        if (String(error).includes("Native composer frame hidden"))
          return false;
        throw error;
      }
    })
    .toBe(true);
  draftBefore = (await frame.evaluate(() => window.moderaPlugin.snapshot()))
    .view.data.drafts[0];
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PERSISTED_DRAFT_QUESTION",
  );
  await expect
    .poll(async () => {
      const target = await frame.locator(".cv-draft-input").boundingBox();
      const host = await page.locator(".composer-workbench-slot").boundingBox();
      const outer = await iframe.boundingBox();
      return target && host && outer
        ? Math.max(
            Math.abs(host.x - target.x),
            Math.abs(host.y - target.y),
            Math.abs(host.width - target.width),
            Math.abs(host.height - target.height),
          )
        : Infinity;
    })
    .toBeLessThan(1);
  assert.equal(requests.length, beforeDragRequests);
  await page.screenshot({
    path: join(artifacts, "dragged-native-composer-slot.png"),
  });
  stage = "workbench-error-layout";
  const frameBeforeError = await iframe.boundingBox();
  await page.locator(".composer-workbench-frame").evaluate((element) => {
    const error = document.createElement("p");
    error.className = "plugin-frontend-error";
    error.dataset.testLayout = "true";
    error.setAttribute("role", "alert");
    error.textContent = "Canvas layout diagnostic ".repeat(50);
    element.prepend(error);
  });
  try {
    assert.deepEqual(await iframe.boundingBox(), frameBeforeError);
    await expect(page.locator('[data-test-layout="true"]')).toHaveCSS(
      "position",
      "absolute",
    );
    await expect(page.locator('[data-test-layout="true"]')).toHaveCSS(
      "overflow-y",
      "auto",
    );
  } finally {
    await page
      .locator('[data-test-layout="true"]')
      .evaluate((element) => element.remove());
  }
  assert.equal(requests.length, beforeDragRequests);
  stage = "scaled-native-slot-alignment";
  const clickZoom = async (direction) => {
    const previous = await frame
      .locator(".react-flow__viewport")
      .evaluate((node) => new DOMMatrix(getComputedStyle(node).transform).a);
    await frame.locator(`.react-flow__controls-${direction}`).click();
    let last = 0,
      stable = 0;
    await expect
      .poll(async () => {
        const next = await frame
          .locator(".react-flow__viewport")
          .evaluate(
            (node) => new DOMMatrix(getComputedStyle(node).transform).a,
          );
        const changed =
          direction === "zoomout"
            ? next < previous - 0.001
            : next > previous + 0.001;
        stable = changed && Math.abs(last - next) < 0.00001 ? stable + 1 : 0;
        last = next;
        return stable;
      })
      .toBeGreaterThanOrEqual(2);
  };
  for (let index = 0; index < 4; index++) await clickZoom("zoomout");
  let scaledBounds;
  await expect
    .poll(async () => {
      const node = await frame.locator(".cv-draft-input").boundingBox();
      const host = await page.locator(".composer-workbench-slot").boundingBox();
      scaledBounds = { node, host };
      return (
        !!node &&
        !!host &&
        ["x", "y", "width", "height"].every(
          (key) => Math.abs(node[key] - host[key]) < 1,
        )
      );
    })
    .toBe(true);
  assert.ok(scaledBounds.host.width < 260);
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PERSISTED_DRAFT_QUESTION",
  );
  assert.equal(requests.length, before);
  await page.screenshot({
    path: join(artifacts, "scaled-native-composer-slot.png"),
  });
  await writeFile(
    join(artifacts, "scaled-native-slot-bounds.json"),
    JSON.stringify(scaledBounds, null, 2),
  );
  for (let index = 0; index < 4; index++) await clickZoom("zoomin");
  await expect
    .poll(async () => {
      const node = await frame.locator(".cv-draft-input").boundingBox();
      const host = await page.locator(".composer-workbench-slot").boundingBox();
      return (
        !!node &&
        !!host &&
        ["x", "y", "width", "height"].every(
          (key) => Math.abs(node[key] - host[key]) < 1,
        )
      );
    })
    .toBe(true);
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PERSISTED_DRAFT_QUESTION",
  );
  stage = "narrow-draft-composer";
  const narrowDraftBefore = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.drafts[0];
  const narrowRequestsBefore = requests.length;
  for (const theme of ["light", "dark"]) {
    await changeToolbarTheme(theme);
    for (const width of [800, 600]) {
      await page.setViewportSize({ width, height: 900 });
      await frame.locator(".react-flow__controls-fitview").click();
      await frame
        .getByRole("button", { name: "编辑问题", exact: true })
        .click();
      await expect(
        page.locator(".composer-workbench-slot textarea"),
      ).toHaveValue("PERSISTED_DRAFT_QUESTION");
      await expect
        .poll(async () => {
          const node = await frame.locator(".cv-draft-input").boundingBox();
          const host = await page
            .locator(".composer-workbench-slot")
            .boundingBox();
          const outer = await iframe.boundingBox();
          return (
            !!node &&
            !!host &&
            !!outer &&
            host.x >= outer.x &&
            host.y >= outer.y &&
            host.x + host.width <= outer.x + outer.width &&
            host.y + host.height <= outer.y + outer.height &&
            ["x", "y", "width", "height"].every(
              (key) => Math.abs(node[key] - host[key]) < 1,
            )
          );
        })
        .toBe(true);
      await page.screenshot({
        path: join(artifacts, `native-draft-${theme}-${width}.png`),
      });
      await page
        .getByRole("button", { name: "草稿执行设置", exact: true })
        .click();
      await expect(settings).toBeVisible();
      await expect(
        settings.getByRole("combobox", { name: "当前草稿角色", exact: true }),
      ).toHaveValue(chosenRole);
      await expect(settings.locator(".selected-model")).toHaveText(
        "test-draft",
      );
      await expect
        .poll(() =>
          settings.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return (
              rect.left >= 0 &&
              rect.right <= innerWidth &&
              rect.top >= 0 &&
              rect.bottom <= innerHeight &&
              element.scrollWidth <= element.clientWidth + 1
            );
          }),
        )
        .toBe(true);
      await page.screenshot({
        path: join(artifacts, `native-draft-settings-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
    }
    await page.setViewportSize({ width: 1400, height: 900 });
  }
  await changeToolbarTheme("light");
  await frame.locator(".react-flow__controls-fitview").click();
  assert.deepEqual(
    (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
      .drafts[0],
    narrowDraftBefore,
  );
  assert.equal(requests.length, narrowRequestsBefore);
  await writeFile(
    join(artifacts, "narrow-draft-result.json"),
    JSON.stringify(
      {
        widths: [800, 600],
        themes: ["light", "dark"],
        inputAligned: true,
        settingsContained: true,
        draftUnchanged: true,
        noModelRequest: true,
      },
      null,
      2,
    ),
  );
  stage = "draft-renderer-reload";
  await page.reload();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  await expect(iframe).toBeAttached();
  frame = await (await iframe.elementHandle()).contentFrame();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PERSISTED_DRAFT_QUESTION",
  );
  const reopenedDraft = await frame.evaluate(
    async () => (await window.moderaPlugin.snapshot()).view.data.drafts[0],
  );
  assert.deepEqual(reopenedDraft, draftBefore);
  assert.equal(requests.length, before);
  stage = "draft-canvas-switch";
  await frame.getByRole("button", { name: "新建画布", exact: true }).click();
  await expect(
    page.locator(".workspace > .composer-with-accessory textarea"),
  ).toBeVisible();
  await expect(
    page.locator(".workspace > .composer-with-accessory textarea"),
  ).toHaveValue("");
  await page
    .locator(".workspace > .composer-with-accessory textarea")
    .fill("OTHER_CANVAS_UNSENT");
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .canvasId,
    )
    .not.toBe(state.view.data.canvasId);
  await expect(
    frame.locator(".cv-canvas-manager > button").first(),
  ).toContainText("未命名画布");
  await frame.locator(".cv-canvas-manager > button").first().click();
  await frame
    .locator(".cv-canvas-menu")
    .getByRole("button", { name: "My Canvas", exact: true })
    .click();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PERSISTED_DRAFT_QUESTION",
  );
  assert.deepEqual(
    await frame.evaluate(
      async () => (await window.moderaPlugin.snapshot()).view.data.drafts[0],
    ),
    draftBefore,
  );
  assert.equal(requests.length, before);
  stage = "draft-application-restart";
  const displayedTurnPositions = () =>
    frame.locator(".react-flow__node").evaluateAll((elements) =>
      elements
        .filter((element) => element.querySelector(".cv-turn"))
        .map((element) => {
          const transform = new DOMMatrix(getComputedStyle(element).transform);
          return {
            id: element.getAttribute("data-id"),
            x: transform.e,
            y: transform.f,
          };
        })
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  let automaticPositionsBefore;
  await expect
    .poll(async () => {
      automaticPositionsBefore = await displayedTurnPositions();
      const positions = (
        await frame.evaluate(() => window.moderaPlugin.snapshot())
      ).view.data.positions;
      return (
        automaticPositionsBefore.length === 2 &&
        automaticPositionsBefore.every((display) =>
          positions.some(
            (saved) =>
              saved.id === display.id &&
              Math.abs(saved.x - display.x) < 0.01 &&
              Math.abs(saved.y - display.y) < 0.01,
          ),
        )
      );
    })
    .toBe(true);
  const persistedAutomaticBefore = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.positions
    .filter((position) =>
      automaticPositionsBefore.some((display) => display.id === position.id),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  await application.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await application.close().catch(() => {});
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  application.process().stdout?.on("data", (chunk) => logs.push(String(chunk)));
  application.process().stderr?.on("data", (chunk) => logs.push(String(chunk)));
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(20000);
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  const restartedIframe = page.locator(".composer-workbench-frame > iframe");
  await expect(restartedIframe).toBeAttached();
  frame = await (await restartedIframe.elementHandle()).contentFrame();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await expect
    .poll(async () => {
      const displayed = await displayedTurnPositions();
      return (
        displayed.length === automaticPositionsBefore.length &&
        displayed.every(
          (position, index) =>
            position.id === automaticPositionsBefore[index].id &&
            Math.abs(position.x - automaticPositionsBefore[index].x) < 0.01 &&
            Math.abs(position.y - automaticPositionsBefore[index].y) < 0.01,
        )
      );
    })
    .toBe(true);
  const persistedAutomaticAfter = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.positions
    .filter((position) =>
      automaticPositionsBefore.some((display) => display.id === position.id),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(persistedAutomaticAfter, persistedAutomaticBefore);
  assert.equal(requests.length, before);
  await page.screenshot({
    path: join(artifacts, "automatic-layout-after-restart.png"),
  });
  await writeFile(
    join(artifacts, "automatic-layout-restart-result.json"),
    JSON.stringify(
      {
        before: persistedAutomaticBefore,
        after: persistedAutomaticAfter,
        displayedBefore: automaticPositionsBefore,
        displayedAfter: await displayedTurnPositions(),
        exactPersistedPositions: true,
        noModelRequest: true,
      },
      null,
      2,
    ),
  );
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PERSISTED_DRAFT_QUESTION",
  );
  assert.deepEqual(
    await frame.evaluate(
      async () => (await window.moderaPlugin.snapshot()).view.data.drafts[0],
    ),
    draftBefore,
  );
  assert.equal(requests.length, before);
  assert.deepEqual(
    await page.evaluate((id) => {
      const key = Object.keys(localStorage).find(
        (key) =>
          key.startsWith("modera.composer.draft.v1:") && key.endsWith(`:${id}`),
      );
      return key ? JSON.parse(localStorage.getItem(key)).execution : undefined;
    }, draftBefore.id),
    executionBefore,
  );
  await frame.locator(".react-flow__controls-fitview").click();
  stage = "second-source-before-send";
  await frame.evaluate(() => {
    window.__draftPointerTrace = [];
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup"])
      document.addEventListener(
        type,
        (event) =>
          window.__draftPointerTrace.push({
            type,
            x: event.clientX,
            y: event.clientY,
            target: String(event.target?.className),
            node: event.target
              ?.closest?.(".react-flow__node")
              ?.getAttribute("data-id"),
          }),
        true,
      );
  });
  await expect
    .poll(async () => {
      const point = await frame
        .locator(".cv-turn .react-flow__handle-bottom")
        .first()
        .boundingBox();
      return (
        point &&
        page.evaluate(
          ({ x, y }) =>
            document.elementFromPoint(x, y) ===
            document.querySelector(".composer-workbench-frame > iframe"),
          { x: point.x + point.width / 2, y: point.y + point.height / 2 },
        )
      );
    })
    .toBe(true);
  let upstream,
    target,
    connectionGeometry = "",
    stableConnection = 0;
  await expect
    .poll(
      async () => {
        const hit = await frame.evaluate(async () => {
          const source = document.querySelector(
            ".cv-turn .react-flow__handle-bottom",
          );
          const target = document.querySelector(
            ".cv-draft .react-flow__handle-top",
          );
          if (!source || !target) return false;
          const previous = JSON.stringify([
            source.getBoundingClientRect().toJSON(),
            target.getBoundingClientRect().toJSON(),
          ]);
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          return (
            previous ===
              JSON.stringify([
                source.getBoundingClientRect().toJSON(),
                target.getBoundingClientRect().toJSON(),
              ]) &&
            [source, target].every((element) => {
              const rect = element.getBoundingClientRect();
              return (
                document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                ) === element
              );
            })
          );
        });
        upstream = await frame
          .locator(".cv-turn .react-flow__handle-bottom")
          .first()
          .boundingBox();
        target = await frame
          .locator(".cv-draft .react-flow__handle-top")
          .boundingBox();
        const signature = JSON.stringify([upstream, target]);
        stableConnection =
          hit && upstream && target && signature === connectionGeometry
            ? stableConnection + 1
            : 0;
        connectionGeometry = signature;
        return stableConnection;
      },
      { intervals: [100] },
    )
    .toBeGreaterThanOrEqual(3);
  assert.ok(upstream && target);
  await page.mouse.move(
    upstream.x + upstream.width / 2,
    upstream.y + upstream.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    target.x + target.width / 2,
    target.y + target.height / 2,
    { steps: 20 },
  );
  await page.mouse.up();
  await expect
    .poll(() =>
      frame.evaluate(
        async () =>
          (await window.moderaPlugin.snapshot()).view.data.drafts[0].sources
            .length,
      ),
    )
    .toBe(2);
  await expect(frame.locator(".cv-draft-sources")).toContainText("2");
  stage = "draft-edge-scope-edit";
  let edgePoint;
  let edgeGeometry = "",
    stableEdgeObservations = 0;
  await expect
    .poll(
      async () => {
        const outer = await page
          .locator(".composer-workbench-frame > iframe")
          .boundingBox();
        if (!outer) return false;
        edgePoint = await frame.evaluate(async (outer) => {
          const viewport = document.querySelector(".react-flow__viewport");
          const transform = viewport?.getAttribute("style");
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          if (viewport?.getAttribute("style") !== transform) return null;
          for (const path of document.querySelectorAll(
            '.react-flow__edge[data-id^="draft-reference:"] .react-flow__edge-path',
          )) {
            for (const fraction of [0.25, 0.5, 0.75]) {
              const point = path.getPointAtLength(
                path.getTotalLength() * fraction,
              );
              const mapped = new DOMPoint(point.x, point.y).matrixTransform(
                path.getScreenCTM(),
              );
              const x = Math.round(outer.x + mapped.x),
                y = Math.round(outer.y + mapped.y);
              const edge = path.closest(".react-flow__edge");
              const safeHit = [-1, 0, 1].every((dx) =>
                [-1, 0, 1].every(
                  (dy) =>
                    document
                      .elementFromPoint(x - outer.x + dx, y - outer.y + dy)
                      ?.closest(".react-flow__edge") === edge,
                ),
              );
              if (safeHit)
                return {
                  x,
                  y,
                  geometry: JSON.stringify([
                    edge.getAttribute("data-id"),
                    path.getAttribute("d"),
                    path.getScreenCTM().toString(),
                    outer,
                    x,
                    y,
                  ]),
                };
            }
          }
          return null;
        }, outer);
        if (!edgePoint) {
          stableEdgeObservations = 0;
          return false;
        }
        stableEdgeObservations =
          edgePoint.geometry === edgeGeometry ? stableEdgeObservations + 1 : 1;
        edgeGeometry = edgePoint.geometry;
        if (stableEdgeObservations < 3) return false;
        return page.evaluate(
          ({ x, y }) =>
            document.elementFromPoint(x, y) ===
            document.querySelector(".composer-workbench-frame > iframe"),
          edgePoint,
        );
      },
      { intervals: [100] },
    )
    .toBe(true);
  await page.mouse.click(edgePoint.x, edgePoint.y);
  const draftScope = frame.getByRole("combobox", {
    name: "草稿引用范围",
    exact: true,
  });
  await expect(draftScope).toBeVisible();
  await draftScope.selectOption("node");
  await expect(draftScope).toHaveValue("node");
  await draftScope.selectOption("full");
  await expect(draftScope).toHaveValue("full");
  const inclusion = frame.getByRole("checkbox", {
    name: "参与上下文",
    exact: true,
  });
  await inclusion.click();
  await expect(inclusion).not.toBeChecked();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .drafts[0].revision,
    )
    .toBe(draftBefore.revision + 4);
  const excludedState = await frame.evaluate(() =>
    window.moderaPlugin.snapshot(),
  );
  const excludedReference =
    excludedState.view.conversationView.composerDrafts[0].reference;
  await writeFile(
    join(artifacts, "excluded-draft-snapshot.json"),
    JSON.stringify(excludedState.view, null, 2),
  );
  const excludedContext = await page.evaluate(
    ({ reference, projectId }) =>
      window.modera.composer.call({
        projectId,
        id: reference.providerId,
        operation: "resolve",
        request: {
          locale: "zh-CN",
          query: "",
          resourceId: reference.resourceId,
        },
      }),
    {
      reference: excludedReference,
      projectId: excludedState.view.data.projectId,
    },
  );
  assert.ok(!excludedContext.text.includes("SOURCE_QUESTION_B"));
  assert.ok(excludedContext.text.includes("SOURCE_QUESTION_A"));
  await inclusion.click();
  await expect(inclusion).toBeChecked();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .drafts[0].revision,
    )
    .toBe(draftBefore.revision + 5);
  const sourceToReconnect = excludedState.view.data.drafts[0].sources[0].source;
  await frame
    .getByRole("button", { name: "删除草稿输入边", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .drafts[0].sources.length,
    )
    .toBe(1);
  await expect(frame.locator(".cv-turn")).toHaveCount(2);
  await frame.locator(".react-flow__controls-fitview").click();
  let reconnectGeometry = "",
    reconnectStable = 0;
  await expect
    .poll(async () => {
      const geometry = await frame.evaluate((sourceId) => {
        const source = document.querySelector(
          `.react-flow__node[data-id="${sourceId}"] .react-flow__handle-bottom`,
        );
        const target = document.querySelector(
          ".cv-draft .react-flow__handle-top",
        );
        if (!source || !target) return "";
        const a = source.getBoundingClientRect(),
          b = target.getBoundingClientRect();
        if (
          document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2) !==
            source ||
          document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) !==
            target
        )
          return "";
        return JSON.stringify([
          a.x,
          a.y,
          a.width,
          a.height,
          b.x,
          b.y,
          b.width,
          b.height,
        ]);
      }, sourceToReconnect);
      reconnectStable =
        geometry && geometry === reconnectGeometry ? reconnectStable + 1 : 0;
      reconnectGeometry = geometry;
      return reconnectStable;
    })
    .toBeGreaterThanOrEqual(3);
  const reconnectSource = await frame
    .locator(
      `.react-flow__node[data-id="${sourceToReconnect}"] .react-flow__handle-bottom`,
    )
    .boundingBox();
  const reconnectTarget = await frame
    .locator(".cv-draft .react-flow__handle-top")
    .boundingBox();
  await page.mouse.move(
    reconnectSource.x + reconnectSource.width / 2,
    reconnectSource.y + reconnectSource.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    reconnectTarget.x + reconnectTarget.width / 2,
    reconnectTarget.y + reconnectTarget.height / 2,
    { steps: 20 },
  );
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .drafts[0].sources.length,
    )
    .toBe(2);
  assert.equal(requests.length, before);
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const input = page.locator(".composer-workbench-slot textarea");
  await expect(page.locator(".composer-workbench-slot")).toHaveAttribute(
    "data-draft-revision",
    String(draftBefore.revision + 7),
  );
  await expect(input).toBeVisible();
  await input.fill("MULTI_SOURCE_QUESTION");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("MULTI_SOURCE_QUESTION\n");
  await input.evaluate((element) => element.blur());
  await expect(input).not.toBeFocused();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  assert.equal(requests.length, before);
  await input.focus();
  assert.equal(requests.length, before);
  await input.evaluate((element) => {
    element.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
      }),
    );
    element.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
  });
  assert.equal(requests.length, before);
  await page.screenshot({ path: join(artifacts, "draft-linked-input.png") });
  stage = "native-draft-submit";
  await application.evaluate(({ ipcMain }) => {
    const channel = "plugins:role-task-start";
    const handler = ipcMain._invokeHandlers.get(channel);
    if (typeof handler !== "function")
      throw new Error("Missing isolated draft commit handler");
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
      await handler(event, ...args);
      throw new Error(
        "Simulated lost role startup response after native execution",
      );
    });
  });
  await input.press("Enter");
  await expect(page.locator(".native-draft-error")).toContainText(
    "Simulated lost role startup response",
  );
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "查询启动结果", exact: true }),
  ).toBeVisible();
  await expect.poll(() => requests.length).toBe(before + 1);
  const startedRequests = requests.length;
  stage = "started-draft-receipt-restart";
  await application.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await application.close().catch(() => {});
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  application.process().stdout?.on("data", (chunk) => logs.push(String(chunk)));
  application.process().stderr?.on("data", (chunk) => logs.push(String(chunk)));
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(20000);
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  const recoveredIframe = page.locator(".composer-workbench-frame > iframe");
  await expect(recoveredIframe).toBeAttached();
  frame = await (await recoveredIframe.elementHandle()).contentFrame();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "MULTI_SOURCE_QUESTION\n",
  );
  await page.getByRole("button", { name: "查询启动结果", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "绑定已启动会话", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".native-draft-error")).toContainText(
    "任务已启动，尚未绑定画布",
  );
  await expect(
    page
      .locator(".composer-workbench-slot")
      .getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await page.screenshot({
    path: join(artifacts, "draft-started-receipt-recovery.png"),
  });
  await page
    .getByRole("button", { name: "绑定已启动会话", exact: true })
    .click();
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  assert.equal(requests.length, startedRequests);
  await expect(frame.locator(".cv-turn")).toHaveCount(3);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  const after = await frame.evaluate(() => window.moderaPlugin.snapshot());
  assert.equal(after.view.data.canvasId, state.view.data.canvasId);
  const created = after.view.data.transcripts.find(
    (item) => item.sessionId !== state.conversation.sessionId,
  );
  assert.ok(created, "Multi-source input must create a fresh native session");
  const roleConversation = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    created.sessionId,
  );
  assert.equal(roleConversation.ok, true);
  assert.equal(roleConversation.value.delegateExecution.roleName, "探索智能体");
  assert.equal(
    roleConversation.value.delegateExecution.selection.model,
    "test-draft",
  );
  assert.equal(
    roleConversation.value.scheduledSource.conversationMode,
    "native",
  );
  const question = created.messages.find((message) => message.role === "user");
  assert.equal(question.inputText, "MULTI_SOURCE_QUESTION");
  assert.ok(
    question.text.includes("SOURCE_QUESTION_A") &&
      question.text.includes("SOURCE_QUESTION_B"),
  );
  assert.equal(
    question.text.split("Question:\nSOURCE_QUESTION_A").length - 1,
    1,
  );
  const position = after.view.data.positions.find(
    (item) => item.id === `${created.sessionId}:${question.id}`,
  );
  assert.deepEqual(
    { x: position.x, y: position.y },
    { x: draftBefore.x, y: draftBefore.y },
  );
  assert.equal(
    after.view.data.references.filter(
      (item) => item.target === `${created.sessionId}:${question.id}`,
    ).length,
    2,
  );
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes("MULTI_SOURCE_QUESTION"),
  );
  assert.equal(requests.at(-1).model, "test-draft");
  await page.screenshot({ path: join(artifacts, "draft-native-answer.png") });
  await frame
    .locator(".cv-turn")
    .filter({ hasText: "MULTI_SOURCE_QUESTION" })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await expect(page.locator(".native-detail-shell")).toContainText(
    "ORIGINAL_ANSWER_EVIDENCE",
  );
  await page.screenshot({ path: join(artifacts, "draft-native-details.png") });
  stage = "cancel-native-draft-input";
  await page.getByRole("button", { name: "关闭会话详情" }).click();
  const cancelledId = "33333333-3333-4333-8333-333333333333";
  await frame.evaluate(
    async ({ id, draft, canvasId }) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId,
          draftId: id,
          x: draft.x,
          y: draft.y + 500,
          sources: draft.sources,
        }),
      ),
    { id: cancelledId, draft: draftBefore, canvasId: state.view.data.canvasId },
  );
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await page
    .locator(".composer-workbench-slot textarea")
    .fill("CANCEL_THIS_INPUT");
  const storedDraft = () =>
    page.evaluate(
      (id) =>
        Object.keys(localStorage).some(
          (key) =>
            key.startsWith("modera.composer.draft.v1:") &&
            key.endsWith(`:${id}`),
        ),
      cancelledId,
    );
  await expect.poll(storedDraft).toBe(true);
  stage = "invalid-draft-reference-preserved";
  await page.evaluate((id) => {
    const key = Object.keys(localStorage).find((key) => key.endsWith(`:${id}`));
    const value = JSON.parse(localStorage.getItem(key));
    value.references = [
      {
        providerId: "unavailable.fixture",
        resourceId: "missing",
        title: "Unavailable evidence",
      },
    ];
    localStorage.setItem(key, JSON.stringify(value));
  }, cancelledId);
  await page.reload();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  const failedIframe = page.locator(".composer-workbench-frame > iframe");
  await expect(failedIframe).toBeAttached();
  frame = await (await failedIframe.elementHandle()).contentFrame();
  await page.evaluate(() =>
    window.modera.surfaces.onFocusComposerDraft((binding) => {
      window.__draftFixtureBinding = binding;
    }),
  );
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const failedInput = page.locator(".composer-workbench-slot textarea");
  await expect(failedInput).toHaveValue("CANCEL_THIS_INPUT");
  const beforeFailure = requests.length;
  await failedInput.press("Enter");
  await expect(
    page.locator(".composer-workbench-slot .native-draft-error"),
  ).toBeVisible();
  await expect(failedInput).toHaveValue("CANCEL_THIS_INPUT");
  assert.equal(requests.length, beforeFailure);
  assert.equal(
    await page.evaluate((id) => {
      const key = Object.keys(localStorage).find((key) =>
        key.endsWith(`:${id}`),
      );
      return JSON.parse(localStorage.getItem(key)).references[0].providerId;
    }, cancelledId),
    "unavailable.fixture",
  );
  stage = "uncertain-startup-reload-blocked";
  await page.evaluate(
    ({ id, canvasId }) => {
      const key = Object.keys(localStorage).find(
        (key) =>
          key.startsWith("modera.composer.draft.v1:") && key.endsWith(`:${id}`),
      );
      const value = JSON.parse(localStorage.getItem(key));
      value.references = [];
      localStorage.setItem(key, JSON.stringify(value));
      const binding = window.__draftFixtureBinding;
      if (
        !binding ||
        binding.draftId !== id ||
        binding.workspaceKey !== canvasId
      )
        throw Error("Authoritative draft binding missing");
      const journal = `modera.composer.start.v1:${[binding.projectId, binding.workbenchId, binding.workspaceKey, binding.draftId].map(encodeURIComponent).join(":")}`;
      localStorage.setItem(
        journal,
        JSON.stringify({ revision: 0, state: "uncertain" }),
      );
    },
    { id: cancelledId, canvasId: state.view.data.canvasId },
  );
  await page.reload();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  const uncertainIframe = page.locator(".composer-workbench-frame > iframe");
  await expect(uncertainIframe).toBeAttached();
  frame = await (await uncertainIframe.elementHandle()).contentFrame();
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const uncertainInput = page.locator(".composer-workbench-slot textarea");
  await expect(uncertainInput).toHaveValue("CANCEL_THIS_INPUT");
  await expect(
    page.locator(".composer-workbench-slot .native-draft-error"),
  ).toContainText("启动结果尚未确认");
  await expect(
    page
      .locator(".composer-workbench-slot")
      .getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  const beforeUncertain = requests.length;
  await uncertainInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  assert.equal(requests.length, beforeUncertain);
  await expect(
    page
      .locator(".composer-workbench-slot")
      .getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await page
    .locator(".composer-workbench-slot .native-draft-error")
    .scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.screenshot({
    path: join(artifacts, "draft-uncertain-blocked.png"),
  });
  stage = "cancel-native-draft-input";
  const beforeCancel = requests.length;
  await frame.getByRole("button", { name: "取消草稿", exact: true }).click();
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  stage = "unrelated-running-draft-input-and-settings";
  await expect.poll(storedDraft).toBe(false);
  assert.equal(requests.length, beforeCancel);
  await frame.evaluate(async () =>
    window.moderaPlugin.requestConversation({
      workspaceKey: (await window.moderaPlugin.snapshot()).view.data.canvasId,
      content: "BACKGROUND_RUNNING_QUESTION",
      references: [],
    }),
  );
  await expect(frame.locator(".cv-turn.running")).toContainText(
    "BACKGROUND_RUNNING_QUESTION",
  );
  const automaticPlacement = await frame.evaluate(() => {
    const running = [...document.querySelectorAll(".cv-turn")].find((node) =>
      node.textContent.includes("BACKGROUND_RUNNING_QUESTION"),
    );
    const bounds = running.getBoundingClientRect();
    const overlaps = [
      ...document.querySelectorAll(".cv-turn, .cv-material, .cv-draft"),
    ]
      .filter((node) => node !== running)
      .some((node) => {
        const other = node.getBoundingClientRect();
        return (
          bounds.left < other.right &&
          bounds.right > other.left &&
          bounds.top < other.bottom &&
          bounds.bottom > other.top
        );
      });
    return {
      overlaps,
      position: running.closest(".react-flow__node").style.transform,
    };
  });
  assert.equal(automaticPlacement.overlaps, false);
  const preservedDraftTurn = await frame
    .locator(".cv-turn")
    .filter({ hasText: "MULTI_SOURCE_QUESTION" })
    .evaluate((node) => {
      const matrix = new DOMMatrix(
        getComputedStyle(node.closest(".react-flow__node")).transform,
      );
      return { x: matrix.m41, y: matrix.m42 };
    });
  assert.ok(
    Math.abs(preservedDraftTurn.x - draftBefore.x) < 0.01 &&
      Math.abs(preservedDraftTurn.y - draftBefore.y) < 0.01,
    JSON.stringify({ preservedDraftTurn, draftBefore }),
  );
  const persistedPlacement = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.positions.find((item) => item.id === position.id);
  assert.deepEqual(
    { x: persistedPlacement.x, y: persistedPlacement.y },
    { x: draftBefore.x, y: draftBefore.y },
  );
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  stage = "unrelated-reference-while-running";
  await frame.evaluate(() => {
    window.__draftPointerTrace = [];
    for (const type of ["pointerdown", "pointerup"])
      document.addEventListener(
        type,
        (event) =>
          window.__draftPointerTrace.push({
            type,
            x: event.clientX,
            y: event.clientY,
            target: String(event.target?.className),
            edge: event.target
              ?.closest?.(".react-flow__edge")
              ?.getAttribute("data-id"),
          }),
        true,
      );
  });
  await expect(
    frame
      .locator(".cv-warning")
      .filter({ hasText: "Node evidence is incomplete" }),
  ).toHaveCount(0);
  const independentEdge = await frame.evaluate(() => {
    const nodes = [...document.querySelectorAll(".react-flow__node")];
    const a = nodes.find((node) =>
      node.textContent.includes("SOURCE_QUESTION_A"),
    );
    const b = nodes.find((node) =>
      node.textContent.includes("SOURCE_QUESTION_B"),
    );
    return `${a.getAttribute("data-id")}>${b.getAttribute("data-id")}`;
  });
  await frame.locator(".react-flow__controls-fitview").click();
  let runningEdgePoint,
    runningEdgeGeometry = "",
    runningStable = 0;
  await expect
    .poll(async () => {
      runningEdgePoint = await frame.evaluate(async (id) => {
        const viewport = document.querySelector(".react-flow__viewport"),
          transform = viewport?.getAttribute("style");
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        if (viewport?.getAttribute("style") !== transform) return null;
        const edge = [...document.querySelectorAll(".react-flow__edge")].find(
          (edge) => edge.getAttribute("data-id") === id,
        );
        const path = edge?.querySelector(".react-flow__edge-path");
        if (!path) return null;
        for (const fraction of [0.25, 0.5, 0.75]) {
          const point = path.getPointAtLength(path.getTotalLength() * fraction);
          const mapped = new DOMPoint(point.x, point.y).matrixTransform(
            path.getScreenCTM(),
          );
          if (
            document
              .elementFromPoint(mapped.x, mapped.y)
              ?.closest(".react-flow__edge") === edge
          )
            return {
              x: mapped.x,
              y: mapped.y,
              geometry: JSON.stringify([
                path.getAttribute("d"),
                path.getScreenCTM().toString(),
                mapped.x,
                mapped.y,
              ]),
            };
        }
        return null;
      }, independentEdge);
      if (!runningEdgePoint) {
        runningStable = 0;
        return false;
      }
      runningStable =
        runningEdgePoint.geometry === runningEdgeGeometry
          ? runningStable + 1
          : 1;
      runningEdgeGeometry = runningEdgePoint.geometry;
      edgeDiagnostics.push({ point: runningEdgePoint, stable: runningStable });
      if (runningStable < 3) return false;
      const box = await page
        .locator(".composer-workbench-frame > iframe")
        .boundingBox();
      const hit = await page.evaluate(
        ({ x, y }) => {
          const element = document.elementFromPoint(x, y),
            frame = document.querySelector(
              ".composer-workbench-frame > iframe",
            );
          return {
            matches: element === frame,
            target: element?.outerHTML.slice(0, 300),
            box: frame?.getBoundingClientRect().toJSON(),
          };
        },
        { x: box.x + runningEdgePoint.x, y: box.y + runningEdgePoint.y },
      );
      edgeDiagnostics.at(-1).parent = hit;
      return hit.matches;
    })
    .toBe(true);
  const runningFrameBox = await page
    .locator(".composer-workbench-frame > iframe")
    .boundingBox();
  await page.mouse.click(
    runningFrameBox.x + runningEdgePoint.x,
    runningFrameBox.y + runningEdgePoint.y,
  );
  const independentScope = frame.getByRole("combobox", {
    name: "引用范围",
    exact: true,
  });
  await expect(independentScope).toBeEnabled();
  await independentScope.selectOption("node");
  await expect(independentScope).toHaveValue("node");
  await expect(frame.locator(".cv-turn.running")).toContainText(
    "BACKGROUND_RUNNING_QUESTION",
  );
  await page.screenshot({
    path: join(artifacts, "unrelated-reference-while-running.png"),
  });
  await frame.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(independentScope).toHaveValue("full");
  await frame.getByRole("button", { name: "重做", exact: true }).click();
  await expect(independentScope).toHaveValue("node");
  await frame
    .getByRole("button", { name: "恢复默认上下文", exact: true })
    .click();
  await expect(independentScope).toHaveCount(0);
  stage = "unrelated-running-draft-input-and-settings";
  const unrelatedId = "88888888-8888-4888-8888-888888888888";
  await frame.evaluate(
    async (id) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId: (await window.moderaPlugin.snapshot()).view.data.canvasId,
          draftId: id,
          x: 500,
          y: 600,
          sources: [],
        }),
      ),
    unrelatedId,
  );
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const unrelatedInput = page.locator(".composer-workbench-slot textarea");
  await unrelatedInput.fill("UNRELATED_UNSENT_QUESTION");
  await expect(unrelatedInput).toHaveValue("UNRELATED_UNSENT_QUESTION");
  const requestsWhileRunning = requests.length;
  await page.getByRole("button", { name: "草稿执行设置", exact: true }).click();
  await expect(
    page.locator(".native-execution-settings .model-menu-trigger"),
  ).toBeEnabled();
  await expect(
    page.getByRole("combobox", { name: "当前草稿角色", exact: true }),
  ).toBeEnabled();
  await expect(frame.locator(".cv-turn.running")).toContainText(
    "BACKGROUND_RUNNING_QUESTION",
  );
  assert.equal(requests.length, requestsWhileRunning);
  await page.screenshot({
    path: join(artifacts, "unrelated-running-draft-settings.png"),
  });
  await page.keyboard.press("Escape");
  await expect(unrelatedInput).toHaveValue("UNRELATED_UNSENT_QUESTION");
  assert.ok(heldResponse);
  heldResponse.end("data: [DONE]\n\n");
  heldResponse = undefined;
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  await frame.getByRole("button", { name: "取消草稿", exact: true }).click();
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  assert.equal(requests.length, requestsWhileRunning);
  stage = "material-to-native-draft";
  const materialId = await frame.evaluate(async (canvasId) => {
    await window.moderaPlugin.action(
      "materials.auto",
      JSON.stringify({ canvasId, enabled: false }),
    );
    const files = await window.moderaPlugin.materials.upload([
      {
        name: "draft-evidence.txt",
        bytes: new TextEncoder().encode(
          "MATERIAL_ORIGINAL_EVIDENCE: native canvas input must contain these exact source words.",
        ),
      },
    ]);
    await window.moderaPlugin.action(
      "materials.add",
      JSON.stringify({
        canvasId,
        attachmentIds: [files[0].id],
        x: 120,
        y: 900,
      }),
    );
    return files[0].id;
  }, state.view.data.canvasId);
  const material = frame.locator(
    `.react-flow__node[data-id="standalone:${materialId}"]`,
  );
  await expect(material).toBeVisible();
  await frame.locator(".react-flow__controls-fitview").click();
  let materialGeometry = "",
    materialStable = 0,
    materialPointer;
  await expect
    .poll(
      async () => {
        const outer = await page
          .locator(".composer-workbench-frame > iframe")
          .boundingBox();
        if (!outer) return 0;
        materialPointer = await material
          .locator(".react-flow__handle-bottom")
          .evaluate(async (handle, outer) => {
            const viewport = document.querySelector(".react-flow__viewport"),
              transform = viewport?.getAttribute("style");
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            if (viewport?.getAttribute("style") !== transform) return null;
            const box = handle.getBoundingClientRect();
            const start = {
              x: Math.round(outer.x + box.x + box.width / 2),
              y: Math.round(outer.y + box.y + box.height / 2),
            };
            const end = {
              x: Math.round(outer.x + outer.width - 120),
              y: Math.round(outer.y + 240),
            };
            if (
              document.elementFromPoint(
                start.x - outer.x,
                start.y - outer.y,
              ) !== handle ||
              !document
                .elementFromPoint(end.x - outer.x, end.y - outer.y)
                ?.classList.contains("react-flow__pane")
            )
              return null;
            return {
              start,
              end,
              box: { x: box.x, y: box.y, width: box.width, height: box.height },
              outer,
              transform,
            };
          }, outer);
        const geometry = JSON.stringify(materialPointer);
        materialStable =
          materialPointer && geometry === materialGeometry
            ? materialStable + 1
            : 0;
        materialGeometry = geometry;
        return materialStable;
      },
      { intervals: [100] },
    )
    .toBeGreaterThanOrEqual(3);
  assert.ok(materialPointer);
  assert.equal(
    await page.evaluate(
      (point) => document.elementFromPoint(point.x, point.y)?.tagName,
      materialPointer.start,
    ),
    "IFRAME",
  );
  const beforeMaterial = requests.length;
  await page.mouse.move(materialPointer.start.x, materialPointer.start.y);
  await page.mouse.down();
  await page.mouse.move(materialPointer.end.x, materialPointer.end.y, {
    steps: 20,
  });
  await page.mouse.up();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  const materialInput = page.locator(".composer-workbench-slot textarea");
  await expect(materialInput).toBeVisible();
  assert.equal(requests.length, beforeMaterial);
  const beforeMaterialNodes = await frame.locator(".cv-turn").count();
  await materialInput.fill("MATERIAL_LINK_QUESTION");
  await materialInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn")).toHaveCount(beforeMaterialNodes + 1);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  const materialResult = await frame.evaluate(() =>
    window.moderaPlugin.snapshot(),
  );
  const materialSession = materialResult.view.data.transcripts.find((item) =>
    item.messages.some(
      (message) => message.inputText === "MATERIAL_LINK_QUESTION",
    ),
  );
  assert.ok(materialSession);
  const materialQuestion = materialSession.messages.find(
    (message) => message.inputText === "MATERIAL_LINK_QUESTION",
  );
  assert.ok(materialQuestion.text.includes("MATERIAL_ORIGINAL_EVIDENCE"));
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes(
      "MATERIAL_ORIGINAL_EVIDENCE",
    ),
  );
  assert.ok(
    materialResult.view.data.draftReceipts.some(
      (receipt) =>
        receipt.sessionId === materialSession.sessionId &&
        receipt.messageId === materialQuestion.id &&
        receipt.sources.some(
          (source) => source.source === `standalone:${materialId}`,
        ),
    ),
  );
  await expect(
    frame
      .locator(".react-flow__edge-text")
      .filter({ hasText: "生成时材料上下文" }),
  ).toHaveCount(1);
  await page.screenshot({
    path: join(artifacts, "material-native-draft-result.png"),
  });
  const generatedMaterialCapture = materialResult.view.data.draftReceipts.find(
    (receipt) =>
      receipt.sessionId === materialSession.sessionId &&
      receipt.messageId === materialQuestion.id,
  ).context;
  assert.ok(generatedMaterialCapture);
  const generatedMaterialRevision = generatedMaterialCapture.sources.find(
    (source) =>
      source.source === `standalone:${materialId}` &&
      source.kind === "material",
  ).revision;
  assert.ok(
    materialResult.view.data.materialSources.some(
      (source) =>
        source.attachmentId === materialId &&
        source.sessionId === materialSession.sessionId &&
        source.messageId === materialQuestion.id &&
        source.revision === generatedMaterialRevision,
    ),
  );
  stage = "removed-material-rejects-send";
  await frame.evaluate(
    async ({ canvasId, materialId }) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId,
          draftId: "44444444-4444-4444-8444-444444444444",
          x: 500,
          y: 1100,
          sources: [
            {
              source: `standalone:${materialId}`,
              depth: "full",
              excluded: false,
            },
          ],
        }),
      ),
    { canvasId: state.view.data.canvasId, materialId },
  );
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await frame.locator(".react-flow__controls-fitview").click();
  await material.getByRole("button", { name: "移出画布", exact: true }).click();
  await expect(material).toHaveCount(0);
  const staleMaterialNode = frame.getByRole("article", {
    name: "MATERIAL_LINK_QUESTION",
    exact: true,
  });
  await expect(
    staleMaterialNode.getByText("回答来源已变化", { exact: true }),
  ).toBeVisible();
  await staleMaterialNode
    .locator('details[aria-label="来源变化"] summary')
    .click();
  await expect(staleMaterialNode).toContainText(generatedMaterialRevision);
  await expect(staleMaterialNode).toContainText("已移出画布");
  const sourceBounds = await staleMaterialNode.evaluate((node) => {
    const details = node.querySelector('details[aria-label="来源变化"]');
    const outer = node.getBoundingClientRect(),
      inner = details.getBoundingClientRect();
    return {
      contained: inner.left >= outer.left && inner.right <= outer.right,
      overflow: details.scrollWidth - details.clientWidth,
    };
  });
  assert.ok(sourceBounds.contained);
  assert.ok(sourceBounds.overflow <= 1);
  const removedEvidence = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.materialDifferences;
  assert.ok(
    removedEvidence.some(
      (item) =>
        item.attachmentId === materialId &&
        item.target === `${materialSession.sessionId}:${materialQuestion.id}` &&
        item.generatedRevision === generatedMaterialRevision &&
        item.state === "removed",
    ),
  );
  await page.screenshot({
    path: join(artifacts, "removed-material-source-difference.png"),
  });
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const removedMaterialInput = page.locator(
    ".composer-workbench-slot textarea",
  );
  await removedMaterialInput.fill("KEEP_REMOVED_MATERIAL_QUESTION");
  const beforeRemovedMaterial = requests.length;
  await removedMaterialInput.press("Enter");
  await expect(
    page.locator(".composer-workbench-slot .native-draft-error"),
  ).toContainText("material source unavailable");
  await expect(removedMaterialInput).toHaveValue(
    "KEEP_REMOVED_MATERIAL_QUESTION",
  );
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  assert.equal(requests.length, beforeRemovedMaterial);
  await frame.getByRole("button", { name: "取消草稿", exact: true }).click();
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  for (const format of ["pdf", "docx"]) {
    stage = `real-${format}-material-native-send`;
    const evidence = `REAL_${format.toUpperCase()}_MATERIAL_EVIDENCE`;
    const question = `REAL_${format.toUpperCase()}_MATERIAL_QUESTION`;
    const bytes =
      format === "pdf" ? materialPdf(evidence) : await materialDocx(evidence);
    const source = await frame.evaluate(
      async ({ name, bytes, canvasId, x, manual }) => {
        const [file] = await window.moderaPlugin.materials.upload([
          { name, bytes: new Uint8Array(bytes) },
        ]);
        await window.moderaPlugin.action(
          "materials.add",
          JSON.stringify({ canvasId, attachmentIds: [file.id], x, y: 1100 }),
        );
        const extraction = await window.moderaPlugin.materials.extract(file.id);
        const draftId = crypto.randomUUID();
        await window.moderaPlugin.action(
          "drafts.create",
          JSON.stringify({
            canvasId,
            draftId,
            x,
            y: 1500,
            sources: manual
              ? [
                  {
                    source: `standalone:${file.id}`,
                    depth: "full",
                    excluded: false,
                  },
                ]
              : [],
          }),
        );
        return { id: file.id, revision: extraction.revision, draftId };
      },
      {
        name: `Evidence.${format}`,
        bytes: [...bytes],
        canvasId: state.view.data.canvasId,
        x: format === "pdf" ? 1800 : 2400,
        manual: format === "pdf",
      },
    );
    await expect(frame.locator(".cv-draft")).toHaveCount(1);
    await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
    const fileInput = page.locator(".composer-workbench-slot textarea");
    await expect(fileInput).toBeVisible();
    const before = requests.length;
    for (let index = 0; index < 2; index++) {
      await fileInput.fill(`@Evidence.${format}`);
      await page
        .locator(".composer-workbench-slot .composer-mentions")
        .getByRole("option")
        .filter({ hasText: `Evidence.${format}` })
        .first()
        .click();
      await expect(
        page.locator(".composer-workbench-slot .composer-mentions pre"),
      ).toContainText(evidence);
      await page
        .locator(".composer-workbench-slot")
        .getByRole("button", { name: "添加引用", exact: true })
        .click();
      await expect(
        page.locator(".composer-workbench-slot .attachment-chip"),
      ).toHaveCount(1);
      await expect
        .poll(
          async () =>
            (
              await frame.evaluate(() => window.moderaPlugin.snapshot())
            ).view.data.drafts.find((item) => item.id === source.draftId)
              ?.mentions?.length ?? 0,
        )
        .toBe(1);
      await expect(fileInput).toBeEnabled();
    }
    const materialMention = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data.drafts.find((item) => item.id === source.draftId);
    assert.equal(materialMention.revision, 1);
    assert.equal(materialMention.mentions[0].introduced, format !== "pdf");
    assert.deepEqual(materialMention.sources, [
      { source: `standalone:${source.id}`, depth: "full", excluded: false },
    ]);
    await expect(
      frame.locator(
        `[data-id="draft-reference:${source.draftId}:standalone:${source.id}"]`,
      ),
    ).toBeVisible();
    await page.screenshot({
      path: join(artifacts, `${format}-mention-visible-edge.png`),
    });
    await page
      .locator(".composer-workbench-slot .attachment-chip button")
      .click();
    await expect
      .poll(
        async () =>
          (
            await frame.evaluate(() => window.moderaPlugin.snapshot())
          ).view.data.drafts.find((item) => item.id === source.draftId)
            ?.mentions?.length ?? -1,
      )
      .toBe(0);
    await expect(fileInput).toBeEnabled();
    const materialAfterRemove = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data.drafts.find((item) => item.id === source.draftId);
    assert.deepEqual(
      materialAfterRemove.sources,
      format === "pdf"
        ? [
            {
              source: `standalone:${source.id}`,
              depth: "full",
              excluded: false,
            },
          ]
        : [],
    );
    await fileInput.fill(`@Evidence.${format}`);
    await page
      .locator(".composer-workbench-slot .composer-mentions")
      .getByRole("option")
      .filter({ hasText: `Evidence.${format}` })
      .first()
      .click();
    await page
      .locator(".composer-workbench-slot")
      .getByRole("button", { name: "添加引用", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await frame.evaluate(() => window.moderaPlugin.snapshot())
          ).view.data.drafts.find((item) => item.id === source.draftId)
            ?.mentions?.length ?? 0,
      )
      .toBe(1);
    await expect(fileInput).toBeEnabled();
    await fileInput.fill(question);
    await page
      .locator(".composer-workbench-slot .native-context-preview summary")
      .click();
    await expect(
      page.locator(".composer-workbench-slot .native-context-preview pre"),
    ).toContainText(evidence);
    const materialPreview = await page
      .locator(".composer-workbench-slot .native-context-preview pre")
      .textContent();
    assert.equal(materialPreview.split(evidence).length - 1, 1);
    assert.equal(requests.length, before);
    await fileInput.press("Enter");
    await expect(frame.locator(".cv-draft")).toHaveCount(0);
    await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
    assert.equal(requests.length, before + 1);
    const payload = JSON.stringify(requests.at(-1).messages);
    assert.equal(payload.split(evidence).length - 1, 1);
    const result = (await frame.evaluate(() => window.moderaPlugin.snapshot()))
      .view.data;
    const transcript = result.transcripts.find((item) =>
      item.messages.some((message) => message.inputText === question),
    );
    assert.ok(transcript);
    const user = transcript.messages.find(
      (message) => message.inputText === question,
    );
    assert.ok(user.text.includes(evidence));
    const receipt = result.draftReceipts.find(
      (item) => item.draftId === source.draftId,
    );
    assert.equal(receipt.sessionId, transcript.sessionId);
    assert.equal(receipt.messageId, user.id);
    assert.ok(
      receipt.context.sources.some(
        (item) =>
          item.source === `standalone:${source.id}` &&
          item.revision === source.revision,
      ),
    );
    assert.ok(
      result.materialSources.some(
        (item) =>
          item.attachmentId === source.id &&
          item.sessionId === transcript.sessionId &&
          item.messageId === user.id &&
          item.revision === source.revision,
      ),
    );
    await writeFile(
      join(artifacts, `${format}-mention-result.json`),
      JSON.stringify(
        {
          existingManualRoot: format === "pdf",
          repeatedAddOneReference: true,
          visibleMaterialEdge: true,
          removalPreservesOnlyManualRoot: true,
          previewEvidenceOnce: true,
          requestEvidenceOnce: true,
          originalInput: user.inputText,
          source,
          receipt,
        },
        null,
        2,
      ),
    );
    await frame.locator(".react-flow__controls-fitview").click();
    await page.screenshot({
      path: join(artifacts, `${format}-material-native-result.png`),
    });
  }
  stage = "immutable-multi-source-execution-snapshot";
  const snapshotSources = await frame.evaluate(async () => {
    const view = (await window.moderaPlugin.snapshot()).view;
    const messages = view.data.transcripts.flatMap((transcript) =>
      transcript.messages
        .filter((message) => message.role === "user")
        .map((message) => ({ sessionId: transcript.sessionId, ...message })),
    );
    const a = messages.find(
      (message) => (message.inputText ?? message.text) === "SOURCE_QUESTION_A",
    );
    const b = messages.find(
      (message) => (message.inputText ?? message.text) === "SOURCE_QUESTION_B",
    );
    const answer = view.data.transcripts
      .find((transcript) => transcript.sessionId === a.sessionId)
      .messages.find((message) => message.role === "assistant");
    return {
      canvasId: view.data.canvasId,
      a: `${a.sessionId}:${a.id}`,
      b: `${b.sessionId}:${b.id}`,
      answerId: answer.id,
    };
  });
  await frame.evaluate(
    async ({ canvasId, a, b }) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId,
          draftId: "99999999-9999-4999-8999-999999999999",
          x: 1200,
          y: 950,
          sources: [
            { source: a, depth: "node", excluded: false },
            { source: b, depth: "full", excluded: false },
          ],
        }),
      ),
    snapshotSources,
  );
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const snapshotInput = page.locator(".composer-workbench-slot textarea");
  await snapshotInput.fill("SNAPSHOT_CAPTURE_QUESTION");
  const beforeSnapshot = requests.length;
  await snapshotInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn.running")).toContainText(
    "SNAPSHOT_CAPTURE_QUESTION",
  );
  const capturedRequest = JSON.stringify(requests.at(-1));
  assert.equal(requests.length, beforeSnapshot + 1);
  assert.ok(
    capturedRequest.includes("SOURCE_QUESTION_A") &&
      capturedRequest.includes("SOURCE_QUESTION_B") &&
      capturedRequest.includes("ORIGINAL_ANSWER_EVIDENCE"),
  );
  const rejectedEdit = await frame.evaluate(async ({ canvasId, a, b }) => {
    const references = (await window.moderaPlugin.snapshot()).view.data
      .references;
    try {
      await window.moderaPlugin.action(
        "references.set",
        JSON.stringify({
          canvasId,
          references: [
            ...references,
            { source: a, target: b, depth: "full", excluded: true },
          ],
        }),
      );
      return "accepted";
    } catch (error) {
      return String(error);
    }
  }, snapshotSources);
  assert.ok(rejectedEdit.includes("Wait for native execution"));
  await frame
    .locator(".cv-turn.running")
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await expect(page.locator(".native-detail-shell textarea")).toBeDisabled();
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await frame.evaluate(
    async ({ canvasId }) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId,
          draftId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          x: 1600,
          y: 950,
          sources: [],
        }),
      ),
    snapshotSources,
  );
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await page
    .locator(".composer-workbench-slot textarea")
    .fill("CHANGED_AFTER_NATIVE_SEND");
  await frame.locator(".react-flow__controls-fitview").click();
  assert.equal(JSON.stringify(requests.at(-1)), capturedRequest);
  assert.equal(requests.length, beforeSnapshot + 1);
  await page.screenshot({
    path: join(artifacts, "immutable-execution-and-unrelated-input.png"),
  });
  await frame.getByRole("button", { name: "取消草稿", exact: true }).click();
  assert.ok(heldResponse);
  heldResponse.end("data: [DONE]\n\n");
  heldResponse = undefined;
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  const snapshotResult = await frame.evaluate(() =>
    window.moderaPlugin.snapshot(),
  );
  const snapshotTurn = snapshotResult.view.data.transcripts
    .flatMap((transcript) => transcript.messages)
    .find((message) => message.inputText === "SNAPSHOT_CAPTURE_QUESTION");
  assert.ok(
    snapshotTurn.text.includes("SOURCE_QUESTION_A") &&
      snapshotTurn.text.includes("SOURCE_QUESTION_B"),
  );
  assert.ok(!snapshotTurn.text.includes("CHANGED_AFTER_NATIVE_SEND"));
  for (const mode of ["从选区提问", "带选区追问"]) {
    stage = `historical-selection-staging-${mode}`;
    const beforeSelection = requests.length;
    const canvasBeforeSelection = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data.canvasId;
    const sessionsBeforeSelection = await page.evaluate(() =>
      window.modera.conversations.list("default"),
    );
    await frame.locator(".react-flow__controls-fitview").click();
    await frame
      .getByRole("article", { name: "SOURCE_QUESTION_A", exact: true })
      .getByRole("button", { name: "查看完整会话", exact: true })
      .click();
    const passage = page.locator(
      `.native-detail-shell .message-row.assistant[data-message-id="${snapshotSources.answerId}"] .message-content`,
    );
    await expect(passage).toContainText("ORIGINAL_ANSWER_EVIDENCE");
    await expect(
      page
        .locator(".native-detail-shell")
        .getByRole("button", { name: "编辑并重发", exact: true }),
    ).toBeVisible();
    // Select rendered prose through the browser Range API, then invoke the normal selection menu.
    await passage.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    await page
      .getByRole("menu", { name: "选区操作", exact: true })
      .getByRole("menuitem", { name: mode, exact: true })
      .click();
    await expect(page.locator(".native-detail-shell")).toBeHidden();
    await expect(frame.locator(".cv-draft")).toHaveCount(1);
    const stagedInput = page.locator(".composer-workbench-slot textarea");
    await expect(stagedInput).toHaveValue(/ORIGINAL_ANSWER_EVIDENCE/);
    const stagedView = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view;
    assert.equal(stagedView.data.canvasId, canvasBeforeSelection);
    assert.deepEqual(stagedView.data.drafts[0].sources, [
      { source: snapshotSources.a, depth: "full", excluded: false },
    ]);
    assert.equal(requests.length, beforeSelection);
    assert.deepEqual(
      await page.evaluate(() => window.modera.conversations.list("default")),
      sessionsBeforeSelection,
    );
    await expect(
      frame.locator('.react-flow__edge[data-id^="draft-reference:"]'),
    ).toHaveCount(1);
    await page.screenshot({
      path: join(
        artifacts,
        mode === "从选区提问"
          ? "historical-selection-ask-draft.png"
          : "historical-selection-explore-draft.png",
      ),
    });
    await frame.getByRole("button", { name: "取消草稿", exact: true }).click();
    await expect(frame.locator(".cv-draft")).toHaveCount(0);
    assert.equal(requests.length, beforeSelection);
  }
  stage = "historical-detail-native-followup";
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "SOURCE_QUESTION_A", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await expect(
    page.locator(
      `.native-detail-shell .message-row.assistant[data-message-id="${snapshotSources.answerId}"]`,
    ),
  ).toBeVisible();
  const beforeHistorical = requests.length,
    historicalNodes = await frame.locator(".cv-turn").count();
  await page
    .locator(".native-detail-shell textarea")
    .fill("HISTORICAL_CONTINUE_QUESTION");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".cv-turn")).toHaveCount(historicalNodes + 1);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeHistorical + 1);
  assert.ok(JSON.stringify(requests.at(-1)).includes("SOURCE_QUESTION_A"));
  assert.ok(!JSON.stringify(requests.at(-1)).includes("SOURCE_QUESTION_B"));
  const historicalView = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view;
  assert.equal(historicalView.data.canvasId, snapshotSources.canvasId);
  const historicalSession = historicalView.data.transcripts.find((transcript) =>
    transcript.messages.some(
      (message) => message.inputText === "HISTORICAL_CONTINUE_QUESTION",
    ),
  );
  assert.ok(historicalSession?.branchedFrom);
  const originalSession = historicalView.data.transcripts.find(
    (transcript) => transcript.sessionId === snapshotSources.a.split(":")[0],
  );
  const originalAnswer = originalSession.messages.find(
    (message) => message.role === "assistant",
  );
  assert.equal(
    historicalSession.branchedFrom.sessionId,
    originalSession.sessionId,
  );
  assert.equal(historicalSession.branchedFrom.messageId, originalAnswer.id);
  assert.equal(
    historicalSession.branchedFrom.inheritedUserMessageIds.length,
    1,
  );
  assert.ok(
    historicalSession.messages.some(
      (message) =>
        historicalSession.branchedFrom.inheritedUserMessageIds.includes(
          message.id,
        ) && message.text === "SOURCE_QUESTION_A",
    ),
  );
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  stage = "historical-selection-immediate-explanation";
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "SOURCE_QUESTION_A", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const explanationPassage = page.locator(
    `.native-detail-shell .message-row.assistant[data-message-id="${snapshotSources.answerId}"] .message-content`,
  );
  await expect(explanationPassage).toBeVisible();
  await expect(
    page
      .locator(".native-detail-shell")
      .getByRole("button", { name: "编辑并重发", exact: true }),
  ).toBeVisible();
  await explanationPassage.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  const beforeExplanation = requests.length,
    explanationNodes = await frame.locator(".cv-turn").count();
  await page
    .getByRole("menu", { name: "选区操作", exact: true })
    .getByRole("menuitem", { name: "解释选区", exact: true })
    .click();
  await expect(frame.locator(".cv-turn")).toHaveCount(explanationNodes + 1);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeExplanation + 1);
  const explanationView = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view;
  assert.equal(explanationView.data.canvasId, snapshotSources.canvasId);
  assert.equal(explanationView.data.drafts.length, 0);
  const explanationSession = explanationView.data.transcripts.find(
    (transcript) =>
      transcript.messages.some((message) =>
        message.inputText?.startsWith("请解释这段内容："),
      ),
  );
  assert.ok(explanationSession?.branchedFrom);
  assert.equal(
    explanationSession.branchedFrom.sessionId,
    originalSession.sessionId,
  );
  assert.equal(explanationSession.branchedFrom.messageId, originalAnswer.id);
  assert.ok(JSON.stringify(requests.at(-1)).includes("SOURCE_QUESTION_A"));
  assert.ok(!JSON.stringify(requests.at(-1)).includes("SOURCE_QUESTION_B"));
  await expect(
    page
      .locator(".native-detail-shell .message-row.user .message-content")
      .last(),
  ).toHaveText(
    explanationSession.messages.find((message) =>
      message.inputText?.startsWith("请解释这段内容："),
    ).inputText,
  );
  await expect(
    page
      .locator(".native-detail-shell .message-row.user .message-content")
      .last(),
  ).not.toContainText("[Context:");
  await page.screenshot({
    path: join(artifacts, "historical-selection-immediate-explanation.png"),
  });
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  stage = "visible-native-multiselection";
  await frame.locator(".react-flow__controls-fitview").click();
  const beforeSelectionRequests = requests.length;
  await frame
    .locator(`.react-flow__node[data-id="${snapshotSources.a}"]`)
    .click();
  await frame
    .locator(`.react-flow__node[data-id="${snapshotSources.b}"]`)
    .click({ modifiers: ["Shift"] });
  await expect(
    frame.getByRole("button", { name: "基于所选节点提问", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: join(artifacts, "native-multiselection-toolbar.png"),
  });
  await frame
    .getByRole("button", { name: "基于所选节点提问", exact: true })
    .click();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await expect(
    frame.locator('.react-flow__edge[data-id^="draft-reference:"]'),
  ).toHaveCount(2);
  const selectionView = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view;
  assert.equal(selectionView.data.canvasId, snapshotSources.canvasId);
  assert.deepEqual(
    selectionView.data.drafts[0].sources.map((source) => source.source).sort(),
    [snapshotSources.a, snapshotSources.b].sort(),
  );
  assert.equal(requests.length, beforeSelectionRequests);
  await expect(page.locator(".composer-workbench-slot textarea")).toBeVisible();
  await page
    .locator(".composer-workbench-slot textarea")
    .fill("MULTISELECTION_SUMMARY_QUESTION");
  await page.screenshot({
    path: join(artifacts, "native-multiselection-draft.png"),
  });
  const selectionNodeCount = await frame.locator(".cv-turn").count();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".cv-turn")).toHaveCount(selectionNodeCount + 1);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeSelectionRequests + 1);
  const selectionResult = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view;
  const selectionSession = selectionResult.data.transcripts.find((transcript) =>
    transcript.messages.some(
      (message) => message.inputText === "MULTISELECTION_SUMMARY_QUESTION",
    ),
  );
  assert.ok(selectionSession);
  assert.ok(!selectionSession.branchedFrom);
  assert.notEqual(selectionSession.sessionId, originalSession.sessionId);
  const selectionPayload = JSON.stringify(requests.at(-1));
  assert.equal(selectionPayload.split("SOURCE_QUESTION_A").length - 1, 1);
  assert.equal(selectionPayload.split("SOURCE_QUESTION_B").length - 1, 1);
  stage = "generated-context-topology-difference";
  const selectionQuestion = selectionSession.messages.find(
    (message) => message.inputText === "MULTISELECTION_SUMMARY_QUESTION",
  );
  const selectionTarget = `${selectionSession.sessionId}:${selectionQuestion.id}`;
  const selectionCapture = selectionResult.data.draftReceipts.find(
    (receipt) =>
      receipt.sessionId === selectionSession.sessionId &&
      receipt.messageId === selectionQuestion.id,
  ).context;
  assert.match(selectionCapture.topologyHash, /^[a-f0-9]{64}$/);
  const selectionOriginalReferences = selectionResult.data.references;
  const beforeDifferenceRequests = requests.length;
  await frame.evaluate(
    async ({ canvasId, references, target }) =>
      window.moderaPlugin.action(
        "references.set",
        JSON.stringify({
          canvasId,
          references: references.filter((edge) => edge.target !== target),
        }),
      ),
    {
      canvasId: snapshotSources.canvasId,
      references: selectionOriginalReferences,
      target: selectionTarget,
    },
  );
  await frame.locator(".react-flow__controls-fitview").click();
  const selectionAnswerNode = frame.getByRole("article", {
    name: "MULTISELECTION_SUMMARY_QUESTION",
    exact: true,
  });
  await expect(
    selectionAnswerNode.getByText("回答来源已变化", { exact: true }),
  ).toBeVisible();
  await selectionAnswerNode
    .locator('details[aria-label="来源变化"] summary')
    .click();
  await expect(selectionAnswerNode).toContainText("上下文连线变化");
  await expect(selectionAnswerNode).toContainText(
    selectionCapture.topologyHash,
  );
  assert.equal(requests.length, beforeDifferenceRequests);
  const changedTopology = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.contextDifferences;
  assert.ok(
    changedTopology.some(
      (difference) =>
        difference.target === selectionTarget &&
        difference.reason === "topology" &&
        difference.generatedRevision === selectionCapture.topologyHash &&
        difference.state === "changed",
    ),
  );
  await page.screenshot({
    path: join(artifacts, "generated-context-topology-difference.png"),
  });
  await frame.evaluate(
    async ({ canvasId, references }) =>
      window.moderaPlugin.action(
        "references.set",
        JSON.stringify({ canvasId, references }),
      ),
    {
      canvasId: snapshotSources.canvasId,
      references: selectionOriginalReferences,
    },
  );
  await expect(
    selectionAnswerNode.locator('details[aria-label="来源变化"]'),
  ).toHaveCount(0);
  assert.equal(requests.length, beforeDifferenceRequests);
  stage = "compiled-native-edit-original-question";
  await selectionAnswerNode
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const historyInput = page
    .locator(".native-detail-shell")
    .getByRole("textbox", { name: "消息", exact: true });
  const beforeHistoryRequests = requests.length;
  await historyInput.fill("UNSENT_HISTORY_DRAFT");
  await historyInput.press("Alt+ArrowUp");
  await expect(historyInput).toHaveValue("MULTISELECTION_SUMMARY_QUESTION");
  await historyInput.press("Alt+ArrowDown");
  await expect(historyInput).toHaveValue("UNSENT_HISTORY_DRAFT");
  assert.equal(requests.length, beforeHistoryRequests);
  await historyInput.fill("");
  const originalCompiledRow = page.locator(
    `.native-detail-shell .message-row.user[data-message-id="${selectionQuestion.id}"]`,
  );
  await expect(originalCompiledRow).toBeVisible();
  await originalCompiledRow
    .getByRole("button", { name: "编辑并重发", exact: true })
    .click();
  const compiledEditor = originalCompiledRow.getByRole("textbox", {
    name: "编辑并重发",
    exact: true,
  });
  await expect(compiledEditor).toHaveValue("MULTISELECTION_SUMMARY_QUESTION");
  await compiledEditor.fill("EDITED_MULTISELECTION_QUESTION");
  const beforeCompiledEdit = requests.length,
    beforeCompiledEditNodes = await frame.locator(".cv-turn").count();
  await originalCompiledRow.locator(".message-inline-edit-send").click();
  await expect(frame.locator(".cv-turn")).toHaveCount(
    beforeCompiledEditNodes + 1,
  );
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeCompiledEdit + 1);
  const editedNativeView = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view;
  const editedNativeSession = editedNativeView.data.transcripts.find(
    (transcript) =>
      transcript.messages.some(
        (message) => message.inputText === "EDITED_MULTISELECTION_QUESTION",
      ),
  );
  assert.ok(editedNativeSession);
  assert.equal(
    editedNativeSession.branchedFrom.sessionId,
    selectionSession.sessionId,
  );
  assert.equal(
    editedNativeSession.branchedFrom.messageId,
    selectionQuestion.id,
  );
  const editedNativeQuestion = editedNativeSession.messages.find(
    (message) => message.inputText === "EDITED_MULTISELECTION_QUESTION",
  );
  assert.equal(
    editedNativeQuestion.text,
    selectionQuestion.text.replace(
      /^MULTISELECTION_SUMMARY_QUESTION/,
      "EDITED_MULTISELECTION_QUESTION",
    ),
  );
  const editModelPayload = JSON.stringify(requests.at(-1));
  assert.equal(editModelPayload.split("SOURCE_QUESTION_A").length - 1, 1);
  assert.equal(editModelPayload.split("SOURCE_QUESTION_B").length - 1, 1);
  assert.ok(!editModelPayload.includes("MULTISELECTION_SUMMARY_QUESTION"));
  assert.ok(
    editedNativeView.data.transcripts
      .find((transcript) => transcript.sessionId === selectionSession.sessionId)
      .messages.some(
        (message) =>
          message.id === selectionQuestion.id &&
          message.inputText === "MULTISELECTION_SUMMARY_QUESTION" &&
          message.text === selectionQuestion.text,
      ),
  );
  await expect(
    page
      .locator(".native-detail-shell .message-row.user .message-content")
      .last(),
  ).toHaveText("EDITED_MULTISELECTION_QUESTION");
  await page.screenshot({
    path: join(artifacts, "compiled-native-edited-question.png"),
  });
  stage = "compiled-native-restore-and-regenerate";
  const editedOriginalRow = page.locator(
    `.native-detail-shell .message-row.user[data-message-id="${editedNativeQuestion.id}"]`,
  );
  await expect(editedOriginalRow).toBeVisible();
  await editedOriginalRow.locator('summary[aria-label="更多消息操作"]').click();
  await page.getByRole("button", { name: "放回输入框", exact: true }).click();
  const restoredNativeInput = page.locator(".native-detail-shell textarea");
  await expect(restoredNativeInput).toHaveValue(
    "EDITED_MULTISELECTION_QUESTION",
  );
  assert.equal(requests.length, beforeCompiledEdit + 1);
  await restoredNativeInput.fill("");
  const editedAssistant = editedNativeSession.messages.find(
    (message) => message.role === "assistant",
  );
  await page
    .locator(
      `.native-detail-shell .message-row.assistant[data-message-id="${editedAssistant.id}"] summary[aria-label="更多消息操作"]`,
    )
    .click();
  const beforeRegenerate = requests.length,
    beforeRegenerateNodes = await frame.locator(".cv-turn").count();
  await page
    .getByRole("button", { name: "在新分支重新生成", exact: true })
    .click();
  await expect(frame.locator(".cv-turn")).toHaveCount(
    beforeRegenerateNodes + 1,
  );
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeRegenerate + 1);
  const regeneratedView = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view;
  const regeneratedSession = regeneratedView.data.transcripts.find(
    (transcript) =>
      transcript.branchedFrom?.sessionId === editedNativeSession.sessionId &&
      transcript.branchedFrom?.messageId === editedNativeQuestion.id,
  );
  assert.ok(regeneratedSession);
  assert.equal(
    regeneratedSession.messages.find(
      (message) => message.inputText === "EDITED_MULTISELECTION_QUESTION",
    ).text,
    editedNativeQuestion.text,
  );
  const regeneratePayload = JSON.stringify(requests.at(-1));
  assert.equal(regeneratePayload.split("SOURCE_QUESTION_A").length - 1, 1);
  assert.equal(regeneratePayload.split("SOURCE_QUESTION_B").length - 1, 1);
  assert.ok(!regeneratePayload.includes("MULTISELECTION_SUMMARY_QUESTION"));
  for (const mode of ["answer", "cancel"]) {
    stage = `canvas-native-question-${mode}`;
    await page
      .getByRole("button", { name: "关闭会话详情", exact: true })
      .click();
    const question = `CANVAS_NATIVE_INTERACTION_${mode.toUpperCase()}`;
    const draftId =
      mode === "answer"
        ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        : "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await frame.evaluate(
      async ({ draftId, mode }) => {
        const canvasId = (await window.moderaPlugin.snapshot()).view.data
          .canvasId;
        await window.moderaPlugin.action(
          "drafts.create",
          JSON.stringify({
            canvasId,
            draftId,
            x: 200,
            y: mode === "answer" ? 2200 : 2800,
            sources: [],
          }),
        );
      },
      { draftId, mode },
    );
    await expect(frame.locator(".cv-draft")).toHaveCount(1);
    await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
    const nativeInput = page.locator(".composer-workbench-slot textarea");
    await expect(nativeInput).toBeVisible();
    await nativeInput.fill(question);
    const beforeInteraction = requests.length;
    await nativeInput.press("Enter");
    await expect(frame.locator(".cv-draft")).toHaveCount(0);
    const runningQuestion = frame.getByRole("article", {
      name: question,
      exact: true,
    });
    await expect(runningQuestion).toHaveClass(/running/);
    await runningQuestion
      .getByRole("button", { name: "查看完整会话", exact: true })
      .click();
    const questionForm = page
      .locator(".native-detail-shell")
      .getByRole("region", {
        name: "请确认本次画布任务的文件范围",
        exact: true,
      });
    await expect(questionForm).toBeVisible();
    await expect(questionForm).toContainText("请确认本次画布任务的文件范围");
    await expect(page.locator(".native-follow-source")).toContainText(question);
    await expect(page.locator(".native-follow-source")).not.toContainText(
      "[Context:",
    );
    await expect(
      page
        .locator(".native-detail-shell")
        .getByRole("textbox", { name: "消息", exact: true }),
    ).toBeDisabled();
    await expect(page.locator(".tool-approval")).toHaveCount(0);
    assert.equal(requests.length, beforeInteraction + 1);
    const pendingView = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data;
    const pendingReceipt = pendingView.draftReceipts.find(
      (item) => item.draftId === draftId,
    );
    assert.ok(pendingReceipt);
    const pendingNative = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      pendingReceipt.sessionId,
    );
    assert.equal(pendingNative.ok, true);
    assert.equal(pendingNative.value.run.status, "running");
    assert.ok(
      pendingNative.value.toolExecution.assistant.toolCalls.some(
        (call) =>
          call.id === "canvas-native-clarification" &&
          call.name === "ask_user_question",
      ),
    );
    await expect(
      questionForm.getByRole("button", { name: "提交回答", exact: true }),
    ).toBeDisabled();
    await page.screenshot({
      path: join(artifacts, `canvas-native-question-${mode}-waiting.png`),
    });
    if (mode === "answer") {
      await questionForm
        .getByRole("checkbox", { name: "保留所有原文件", exact: true })
        .check();
      await questionForm
        .getByRole("textbox", { name: "补充回答", exact: true })
        .fill("已确认，只增加文件，不删除现有文件。");
      await questionForm
        .getByRole("button", { name: "提交回答", exact: true })
        .click();
    } else
      await questionForm
        .getByRole("button", { name: "取消回答", exact: true })
        .click();
    const answer =
      mode === "answer"
        ? "CANVAS_NATIVE_INTERACTION_COMPLETED"
        : "CANVAS_NATIVE_INTERACTION_CANCELLED";
    await expect(
      page
        .locator(".native-detail-shell .message-content")
        .filter({ hasText: answer })
        .last(),
    ).toBeVisible();
    await expect(runningQuestion).not.toHaveClass(/running/);
    assert.equal(requests.length, beforeInteraction + 2);
    const toolAnswer = requests
      .at(-1)
      .messages.find(
        (message) =>
          message.role === "tool" &&
          message.tool_call_id === "canvas-native-clarification",
      );
    assert.ok(toolAnswer);
    const result = JSON.parse(toolAnswer.content);
    assert.equal(result.answered, mode === "answer");
    assert.equal(result.cancelled, mode === "cancel");
    assert.deepEqual(
      result.selectedOptions,
      mode === "answer" ? ["保留所有原文件"] : [],
    );
    if (mode === "answer")
      assert.equal(result.customAnswer, "已确认，只增加文件，不删除现有文件。");
    const completed = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      pendingReceipt.sessionId,
    );
    assert.equal(completed.value.run.status, "completed");
    assert.equal(completed.value.run.runId, pendingNative.value.run.runId);
    assert.equal(
      completed.value.messages.filter((message) => message.role === "user")
        .length,
      1,
    );
    assert.equal(
      completed.value.messages.filter(
        (message) => message.role === "assistant" && message.content === answer,
      ).length,
      1,
    );
    assert.equal(
      completed.value.messages.filter(
        (message) =>
          message.role === "tool" &&
          message.toolCallId === "canvas-native-clarification",
      ).length,
      1,
    );
    const finishedView = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data;
    assert.equal(finishedView.canvasId, regeneratedView.data.canvasId);
    assert.equal(
      finishedView.draftReceipts.find((item) => item.draftId === draftId)
        .sessionId,
      pendingReceipt.sessionId,
    );
    await expect(
      page
        .locator(".native-detail-shell")
        .getByRole("textbox", { name: "消息", exact: true }),
    ).toBeEnabled();
    await page.screenshot({
      path: join(artifacts, `canvas-native-question-${mode}-completed.png`),
    });
  }
  for (const mode of ["allow", "deny"]) {
    stage = `native-workspace-approval-${mode}`;
    await page.getByRole("button", { name: "关闭会话详情" }).click();
    const question = `CANVAS_NATIVE_APPROVAL_${mode.toUpperCase()}`;
    const draftId =
      mode === "allow"
        ? "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        : "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const before = requests.length;
    await frame.evaluate(
      async (input) =>
        window.moderaPlugin.action("drafts.create", JSON.stringify(input)),
      {
        canvasId: regeneratedView.data.canvasId,
        draftId,
        x: 200,
        y: mode === "allow" ? 3400 : 4000,
        sources: [],
      },
    );
    const draft = frame.locator(`[data-id="draft:${draftId}"]`);
    await draft.getByRole("button", { name: "编辑问题", exact: true }).click();
    const input = page
      .locator(".composer-workbench-slot")
      .getByRole("textbox", { name: "消息", exact: true });
    await input.fill(question);
    await input.press("Enter");
    const node = frame.getByRole("article", { name: question, exact: true });
    await expect(node).toHaveClass(/running/);
    await node
      .getByRole("button", { name: "查看完整会话", exact: true })
      .click();
    const detail = page.locator(".native-detail-shell");
    const approval = detail.locator(".mu-agent-tool-approval");
    await expect(approval).toBeVisible();
    await expect(approval.locator(".mu-agent-tool-view").first()).toBeVisible();
    await expect(approval).toContainText(`canvas-approval-${mode}.txt`);
    await expect(approval).toContainText("尚未修改文件");
    await expect(
      detail.getByRole("textbox", { name: "消息", exact: true }),
    ).toBeDisabled();
    assert.equal(requests.length, before + 1);
    const pendingView = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data;
    const receipt = pendingView.draftReceipts.find(
      (item) => item.draftId === draftId,
    );
    assert.ok(receipt);
    const pending = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      receipt.sessionId,
    );
    assert.equal(pending.ok, true);
    assert.equal(pending.value.title, question.slice(0, 32));
    const catalog = await page.evaluate(() => window.modera.projects.list());
    const workspace =
      pending.value.projectId === "independent"
        ? join(data, "conversation-workspaces", receipt.sessionId)
        : catalog.items.find((item) => item.id === pending.value.projectId)
            ?.path;
    assert.ok(
      workspace,
      JSON.stringify({ projectId: pending.value.projectId, catalog }),
    );
    assert.ok(resolve(workspace).startsWith(resolve(root) + sep));
    const file = join(workspace, `canvas-approval-${mode}.txt`);
    await assert.rejects(stat(file), { code: "ENOENT" });
    await page.screenshot({
      path: join(artifacts, `canvas-native-approval-${mode}-waiting.png`),
    });
    await approval
      .getByRole("button", {
        name: mode === "allow" ? "允许" : "拒绝",
        exact: true,
      })
      .click();
    const answer = `${question}_COMPLETED`;
    await expect(
      detail.locator(".message-content").filter({ hasText: answer }).last(),
    ).toBeVisible();
    await expect(node).not.toHaveClass(/running/);
    await expect(approval).toBeHidden();
    assert.equal(requests.length, before + 2);
    assert.ok(
      requests
        .at(-1)
        .messages.some(
          (message) =>
            message.role === "tool" &&
            message.tool_call_id === "canvas-native-write",
        ),
    );
    if (mode === "allow")
      assert.equal(await readFile(file, "utf8"), `Canvas approved ${mode}\n`);
    else await assert.rejects(stat(file), { code: "ENOENT" });
    const completed = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      receipt.sessionId,
    );
    assert.equal(completed.value.run.status, "completed");
    assert.equal(completed.value.run.runId, pending.value.run.runId);
    assert.equal(
      completed.value.messages.filter((message) => message.role === "user")
        .length,
      1,
    );
    assert.equal(
      completed.value.messages.filter(
        (message) => message.role === "assistant" && message.content === answer,
      ).length,
      1,
    );
    const finished = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data;
    assert.equal(finished.canvasId, regeneratedView.data.canvasId);
    assert.equal(
      finished.draftReceipts.find((item) => item.draftId === draftId).sessionId,
      receipt.sessionId,
    );
    await expect(
      detail.getByRole("textbox", { name: "消息", exact: true }),
    ).toBeEnabled();
    await page.screenshot({
      path: join(artifacts, `canvas-native-approval-${mode}-completed.png`),
    });
  }
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        simulatedProvider: true,
        stage,
        requests: requests.length,
        checks: [
          "opaque frame",
          "real pointer drag",
          "inline native input",
          "no automatic generation",
          "no detail popup",
          "renderer reload preserves input and graph",
          "application restart preserves input and graph",
          "two sources before send",
          "blur does not send",
          "Shift+Enter",
          "IME composition",
          "native fresh multi-source session",
          "original question",
          "dedup",
          "exact position and references",
          "native details",
          "cancel clears persisted host input",
          "cancel does not execute",
          "running ancestry locks",
          "independent reference undo and redo while running",
          "immutable native execution snapshot",
          "historical selection ask and explore stage without execution or branching",
          "historical detail followup uses exact native branch",
          "immediate explanation in the same canvas",
          "native interaction answer continues exact run",
          "native interaction cancellation stays in exact session",
        ],
      },
      null,
      2,
    ),
  );
  stage = "native-draft-composer-attachment";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  const attachmentDraftId = "fefefefe-fefe-4efe-8efe-fefefefefefe";
  await frame.evaluate(
    async (draftId) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId: (await window.moderaPlugin.snapshot()).view.data.canvasId,
          draftId,
          x: 1700,
          y: 1900,
          sources: [],
        }),
      ),
    attachmentDraftId,
  );
  await frame.locator(".react-flow__controls-fitview").click();
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  const attachmentInput = page.locator(".composer-workbench-slot textarea");
  await expect(attachmentInput).toBeVisible();
  const beforeAttachment = requests.length;
  await page
    .locator(".composer-workbench-slot .composer")
    .evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File(
          ["NATIVE_COMPOSER_ATTACHMENT_EXACT_EVIDENCE"],
          "native-composer-evidence.txt",
          { type: "text/plain" },
        ),
      );
      element.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      );
    });
  await expect(
    page.locator(".composer-workbench-slot .attachment-list"),
  ).toContainText("native-composer-evidence.txt");
  nativeComposerAttachmentId = await page.evaluate((id) => {
    const key = Object.keys(localStorage).find(
      (key) =>
        key.startsWith("modera.composer.draft.v1:") && key.endsWith(`:${id}`),
    );
    return key
      ? JSON.parse(localStorage.getItem(key)).attachments[0].id
      : undefined;
  }, attachmentDraftId);
  assert.ok(nativeComposerAttachmentId);
  assert.equal(requests.length, beforeAttachment);
  await attachmentInput.fill("NATIVE_COMPOSER_ATTACHMENT_QUESTION");
  await attachmentInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  const attachmentNode = frame
    .locator(".cv-turn")
    .filter({ hasText: "NATIVE_COMPOSER_ATTACHMENT_QUESTION" });
  await attachmentNode
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const attachmentDetail = page.locator(".native-detail-shell");
  await expect(
    attachmentDetail.getByRole("button", { name: "允许", exact: true }),
  ).toBeVisible();
  await expect(
    attachmentDetail.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeDisabled();
  assert.equal(requests.length, beforeAttachment + 1);
  await page.screenshot({
    path: join(artifacts, "native-composer-attachment-approval.png"),
  });
  await attachmentDetail
    .getByRole("button", { name: "允许", exact: true })
    .click();
  await expect(attachmentDetail).toContainText(
    "NATIVE_COMPOSER_ATTACHMENT_COMPLETED",
  );
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  const attachmentReceipt = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.draftReceipts.find((item) => item.draftId === attachmentDraftId);
  assert.ok(attachmentReceipt);
  const attachmentConversation = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    attachmentReceipt.sessionId,
  );
  assert.equal(attachmentConversation.ok, true);
  const attachmentQuestion = attachmentConversation.value.messages.find(
    (item) => item.id === attachmentReceipt.messageId,
  );
  assert.equal(attachmentQuestion.attachments.length, 1);
  assert.equal(
    attachmentQuestion.attachments[0].name,
    "native-composer-evidence.txt",
  );
  assert.equal(
    attachmentQuestion.attachments[0].id,
    nativeComposerAttachmentId,
  );
  assert.equal(requests.length, beforeAttachment + 2);
  assert.ok(
    JSON.stringify(requests[beforeAttachment]).includes(
      nativeComposerAttachmentId,
    ),
  );
  const attachmentRequest = JSON.stringify(requests.at(-1));
  assert.equal(
    attachmentRequest.split("NATIVE_COMPOSER_ATTACHMENT_EXACT_EVIDENCE")
      .length - 1,
    1,
  );
  await expect(page.locator(".native-detail-shell")).toContainText(
    "native-composer-evidence.txt",
  );
  await page.screenshot({
    path: join(artifacts, "native-composer-attachment-detail.png"),
  });
  await writeFile(
    join(artifacts, "native-composer-attachment-result.json"),
    JSON.stringify(
      {
        draftId: attachmentDraftId,
        receipt: attachmentReceipt,
        attachmentId: attachmentQuestion.attachments[0].id,
        nativeDropEvent: true,
        exactEvidenceOnce: true,
        nativeSessionAttachment: true,
      },
      null,
      2,
    ),
  );
  stage = "narrow-native-detail-layout";
  for (const width of [1100, 800, 600]) {
    await page.setViewportSize({ width, height: 900 });
    const detail = page.locator(".native-detail-shell");
    await expect(detail).toBeVisible();
    await expect
      .poll(async () =>
        detail.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight &&
            element.scrollWidth <= element.clientWidth + 1
          );
        }),
      )
      .toBe(true);
    for (const target of [
      detail.getByRole("textbox", { name: "消息", exact: true }),
      page.getByRole("button", { name: "关闭会话详情", exact: true }),
    ]) {
      await expect(target).toBeVisible();
      await expect
        .poll(async () =>
          target.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return (
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= innerWidth &&
              rect.bottom <= innerHeight
            );
          }),
        )
        .toBe(true);
    }
    await page.screenshot({
      path: join(artifacts, `native-detail-width-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  stage = "dark-narrow-native-detail-layout";
  await expect(page.locator(".workspace.native-workbench")).not.toHaveAttribute(
    "data-native-detail-narrow",
    "true",
  );
  await page.evaluate(async () => {
    const stored = JSON.parse(localStorage.getItem("modera.theme") || "{}");
    localStorage.setItem(
      "modera.theme",
      JSON.stringify({ ...stored, mode: "dark" }),
    );
    document.documentElement.dataset.theme = "dark";
    await window.modera.app.setTheme("dark");
    window.dispatchEvent(new Event("modera:theme-change"));
  });
  await expect
    .poll(async () => {
      try {
        return (await frame.evaluate(() => window.moderaPlugin.snapshot()))
          .theme.mode;
      } catch (error) {
        if (String(error).includes("Native composer frame hidden"))
          return "waiting-for-layout";
        throw error;
      }
    })
    .toBe("dark");
  for (const width of [1100, 800, 600]) {
    await page.setViewportSize({ width, height: 900 });
    const detail = page.locator(".native-detail-shell");
    await expect(detail).toBeVisible();
    await expect
      .poll(async () =>
        detail.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight &&
            element.scrollWidth <= element.clientWidth + 1
          );
        }),
      )
      .toBe(true);
    for (const target of [
      detail.getByRole("textbox", { name: "消息", exact: true }),
      page.getByRole("button", { name: "关闭会话详情", exact: true }),
    ]) {
      await expect(target).toBeVisible();
      await expect
        .poll(async () =>
          target.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return (
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= innerWidth &&
              rect.bottom <= innerHeight
            );
          }),
        )
        .toBe(true);
    }
    await page.screenshot({
      path: join(artifacts, `native-detail-dark-width-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await writeFile(
    join(artifacts, "narrow-layout-result.json"),
    JSON.stringify(
      {
        widths: [1100, 800, 600],
        detailContained: true,
        inputAndCloseContained: true,
        themes: ["light", "dark"],
      },
      null,
      2,
    ),
  );
  stage = "narrow-long-canvas-toolbar";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await checkLongToolbar(page, frame, "dark");
  stage = "native-draft-plugin-revocation";
  const revokedDraftId = "abababab-abab-4bab-8bab-abababababab";
  await frame.evaluate(
    async (draftId) =>
      window.moderaPlugin.action(
        "drafts.create",
        JSON.stringify({
          canvasId: (await window.moderaPlugin.snapshot()).view.data.canvasId,
          draftId,
          x: 2200,
          y: 2500,
          sources: [],
        }),
      ),
    revokedDraftId,
  );
  await frame.locator(".react-flow__controls-fitview").click();
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await page
    .locator(".composer-workbench-slot textarea")
    .fill("PRESERVED_AFTER_PLUGIN_REVOCATION");
  const revocationBefore = await frame.evaluate(() =>
    window.moderaPlugin.snapshot(),
  );
  const revokedReference =
    revocationBefore.view.conversationView.composerDrafts.find(
      (item) => item.id === revokedDraftId,
    ).reference;
  const beforeRevocationRequests = requests.length;
  const disabled = await page.evaluate(() =>
    window.modera.plugins.setEnabled("modera.canvas", null, false),
  );
  assert.equal(disabled.ok, true);
  await expect(page.locator(".composer-workbench-slot")).toHaveCount(0);
  const staleResolve = await page.evaluate(
    async ({ reference, projectId }) => {
      try {
        await window.modera.composer.call({
          projectId,
          id: reference.providerId,
          operation: "resolve",
          request: {
            locale: "zh-CN",
            query: "",
            resourceId: reference.resourceId,
          },
        });
        return "accepted";
      } catch (error) {
        return String(error);
      }
    },
    {
      reference: revokedReference,
      projectId: revocationBefore.view.data.projectId,
    },
  );
  assert.notEqual(staleResolve, "accepted");
  assert.equal(requests.length, beforeRevocationRequests);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.canvas",
      null,
      true,
    );
    if (!ticket.ok) throw Error(JSON.stringify(ticket));
    const result = await window.modera.plugins.setEnabled(
      "modera.canvas",
      null,
      true,
      ticket.value.token,
    );
    if (!result.ok) throw Error(JSON.stringify(result));
  });
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  const restoredIframe = page.locator(".composer-workbench-frame > iframe");
  await expect(restoredIframe).toBeAttached();
  frame = await (await restoredIframe.elementHandle()).contentFrame();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await frame.getByRole("button", { name: "编辑问题", exact: true }).click();
  await expect(page.locator(".composer-workbench-slot textarea")).toHaveValue(
    "PRESERVED_AFTER_PLUGIN_REVOCATION",
  );
  const revocationAfter = await frame.evaluate(() =>
    window.moderaPlugin.snapshot(),
  );
  assert.equal(
    revocationAfter.view.data.canvasId,
    revocationBefore.view.data.canvasId,
  );
  assert.deepEqual(
    revocationAfter.view.data.drafts,
    revocationBefore.view.data.drafts,
  );
  assert.equal(requests.length, beforeRevocationRequests);
  await page.screenshot({
    path: join(artifacts, "native-draft-after-reenable.png"),
  });
  await writeFile(
    join(artifacts, "native-draft-revocation-result.json"),
    JSON.stringify(
      {
        slotRemoved: true,
        staleResolveRejected: staleResolve,
        sameCanvasAndDraft: true,
        originalInputRestored: true,
        noModelRequest: true,
      },
      null,
      2,
    ),
  );
  stage = "native-draft-node-mention";
  const mentionInput = page.locator(".composer-workbench-slot textarea");
  const mentionBeforeRequests = requests.length;
  for (let index = 0; index < 2; index++) {
    await mentionInput.fill("@SOURCE_QUESTION_A");
    await page
      .locator(".composer-workbench-slot .composer-mentions")
      .getByRole("option")
      .filter({ hasText: "SOURCE_QUESTION_A" })
      .first()
      .click();
    await expect(
      page.locator(".composer-workbench-slot .composer-mentions pre"),
    ).toContainText("ORIGINAL_ANSWER_EVIDENCE");
    await page
      .locator(".composer-workbench-slot")
      .getByRole("button", { name: "添加引用", exact: true })
      .click();
    await expect(
      page.locator(".composer-workbench-slot .attachment-chip"),
    ).toHaveCount(1);
    await expect
      .poll(
        async () =>
          (
            await frame.evaluate(() => window.moderaPlugin.snapshot())
          ).view.data.drafts.find((item) => item.id === revokedDraftId)?.sources
            .length,
      )
      .toBe(1);
    await expect(mentionInput).toBeEnabled();
  }
  assert.equal(requests.length, mentionBeforeRequests);
  const mentionDraft = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.drafts.find((item) => item.id === revokedDraftId);
  assert.equal(mentionDraft.revision, 1);
  assert.equal(mentionDraft.mentions.length, 1);
  assert.equal(mentionDraft.mentions[0].introduced, true);
  const mentionSource = mentionDraft.sources[0].source;
  await expect(
    frame.locator(
      `[data-id="draft-reference:${revokedDraftId}:${mentionSource}"]`,
    ),
  ).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "native-mention-visible-edge.png"),
  });
  await page
    .locator(".composer-workbench-slot .attachment-chip button")
    .click();
  await expect(
    page.locator(".composer-workbench-slot .attachment-chip"),
  ).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (
          await frame.evaluate(() => window.moderaPlugin.snapshot())
        ).view.data.drafts.find((item) => item.id === revokedDraftId)?.sources
          .length,
    )
    .toBe(0);
  await expect(mentionInput).toBeEnabled();
  await expect(
    frame.locator(
      `[data-id="draft-reference:${revokedDraftId}:${mentionSource}"]`,
    ),
  ).toHaveCount(0);
  // Set up an existing manual graph root, then exercise the standard mention UI again.
  await frame.evaluate(
    async ({ draftId, source }) => {
      const data = (await window.moderaPlugin.snapshot()).view.data,
        draft = data.drafts.find((item) => item.id === draftId);
      await window.moderaPlugin.action(
        "drafts.patch",
        JSON.stringify({
          canvasId: data.canvasId,
          draftId,
          revision: draft.revision,
          sources: [{ source, depth: "node", excluded: false }],
        }),
      );
    },
    { draftId: revokedDraftId, source: mentionSource },
  );
  await expect(mentionInput).toBeEnabled();
  for (let index = 0; index < 2; index++) {
    await mentionInput.fill("@SOURCE_QUESTION_A");
    await page
      .locator(".composer-workbench-slot .composer-mentions")
      .getByRole("option")
      .filter({ hasText: "SOURCE_QUESTION_A" })
      .first()
      .click();
    await page
      .locator(".composer-workbench-slot")
      .getByRole("button", { name: "添加引用", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await frame.evaluate(() => window.moderaPlugin.snapshot())
          ).view.data.drafts.find((item) => item.id === revokedDraftId)
            ?.mentions.length,
      )
      .toBe(1);
    await expect(mentionInput).toBeEnabled();
    const data = (
      await frame.evaluate(() => window.moderaPlugin.snapshot())
    ).view.data.drafts.find((item) => item.id === revokedDraftId);
    assert.deepEqual(data.sources, [
      { source: mentionSource, depth: "node", excluded: false },
    ]);
    assert.equal(data.mentions[0].introduced, false);
    if (index === 0) {
      await page
        .locator(".composer-workbench-slot .attachment-chip button")
        .click();
      await expect
        .poll(
          async () =>
            (
              await frame.evaluate(() => window.moderaPlugin.snapshot())
            ).view.data.drafts.find((item) => item.id === revokedDraftId)
              ?.mentions.length,
        )
        .toBe(0);
      const retained = (
        await frame.evaluate(() => window.moderaPlugin.snapshot())
      ).view.data.drafts.find((item) => item.id === revokedDraftId);
      assert.deepEqual(retained.sources, [
        { source: mentionSource, depth: "node", excluded: false },
      ]);
      await expect(mentionInput).toBeEnabled();
    }
  }
  assert.equal(requests.length, mentionBeforeRequests);
  await mentionInput.fill("NATIVE_NODE_MENTION_QUESTION");
  await page
    .locator(".composer-workbench-slot .native-context-preview summary")
    .click();
  await expect(
    page.locator(".composer-workbench-slot .native-context-preview pre"),
  ).toContainText("ORIGINAL_ANSWER_EVIDENCE");
  const mentionPreview = await page
    .locator(".composer-workbench-slot .native-context-preview pre")
    .textContent();
  assert.equal(mentionPreview.split("ORIGINAL_ANSWER_EVIDENCE").length - 1, 1);
  const expandedComposerBounds = await page
    .locator(".composer-workbench-slot")
    .evaluate((slot) => {
      const parent = slot.getBoundingClientRect();
      return [
        ...slot.querySelectorAll(".native-context-preview, .composer"),
      ].map((element) => {
        const child = element.getBoundingClientRect();
        return {
          contained:
            child.top >= parent.top - 1 &&
            child.bottom <= parent.bottom + 1 &&
            child.left >= parent.left - 1 &&
            child.right <= parent.right + 1,
          width: child.width,
          height: child.height,
        };
      });
    });
  assert.equal(expandedComposerBounds.length, 2);
  assert.ok(
    expandedComposerBounds.every(
      (element) => element.contained && element.width > 0 && element.height > 0,
    ),
  );
  await page.screenshot({
    path: join(artifacts, "native-mention-graph-preview.png"),
  });
  await mentionInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, mentionBeforeRequests + 1);
  const mentionRequest = JSON.stringify(requests.at(-1));
  assert.equal(mentionRequest.split("ORIGINAL_ANSWER_EVIDENCE").length - 1, 1);
  const mentionReceipt = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.draftReceipts.find((item) => item.draftId === revokedDraftId);
  assert.ok(mentionReceipt);
  assert.deepEqual(mentionReceipt.sources, [
    { source: mentionSource, depth: "node", excluded: false },
  ]);
  const mentionConversation = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    mentionReceipt.sessionId,
  );
  assert.equal(mentionConversation.ok, true);
  assert.equal(
    mentionConversation.value.messages.find(
      (item) => item.id === mentionReceipt.messageId,
    ).contextInput,
    "NATIVE_NODE_MENTION_QUESTION",
  );
  await writeFile(
    join(artifacts, "native-node-mention-result.json"),
    JSON.stringify(
      {
        previewBeforeAdd: true,
        repeatedAddOneReference: true,
        visibleGraphEdge: true,
        removalClearsIntroducedEdge: true,
        removalPreservesManualNodeScope: true,
        graphPreviewEvidenceOnce: true,
        evidenceOnce: true,
        receipt: mentionReceipt,
        originalInput: true,
      },
      null,
      2,
    ),
  );
  console.log(`Canvas inline draft composer passed: ${artifacts}`);
} catch (error) {
  await application
    ?.windows()[0]
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ stage, error: String(error), requests }, null, 2),
  );
  await writeFile(
    join(artifacts, "edge-diagnostics.json"),
    JSON.stringify(edgeDiagnostics.slice(-50), null, 2),
  );
  await writeFile(join(artifacts, "host.log"), logs.join("\n"));
  const page = application?.windows()[0];
  if (page)
    await writeFile(
      join(artifacts, "frontend-geometry.json"),
      JSON.stringify(
        await page.evaluate(() => {
          const element = document.querySelector(".composer-workbench-frame");
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          const parents = [];
          for (let parent = element; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            parents.push({
              className: parent.className,
              rect: parent.getBoundingClientRect().toJSON(),
              overflowX: style.overflowX,
              overflowY: style.overflowY,
              resizing: parent.getAttribute("data-panel-resizing"),
            });
          }
          return {
            hidden: document.hidden,
            width: innerWidth,
            height: innerHeight,
            parents,
            overlays: [
              ...document.querySelectorAll(
                '[role="dialog"], [role="menu"], [aria-modal="true"]',
              ),
            ].map((node) => ({
              html: node.outerHTML.slice(0, 300),
              rect: node.getBoundingClientRect().toJSON(),
              containsFrame: node.contains(element),
            })),
            points: [
              [rect.x + 10, rect.y + 10],
              [rect.right - 10, rect.bottom - 10],
              [rect.x + rect.width / 2, rect.y + rect.height / 2],
            ].map(([x, y]) => {
              const top = document.elementFromPoint(x, y);
              return {
                x,
                y,
                top: top?.outerHTML.slice(0, 300),
                contained: !!top && element.contains(top),
              };
            }),
          };
        }),
        null,
        2,
      ),
    ).catch(() => {});
  if (page)
    for (const frame of page.frames())
      if (frame.url().startsWith("df-plugin-document:"))
        await writeFile(
          join(artifacts, "pointer-trace.json"),
          JSON.stringify(
            await frame.evaluate(() => window.__draftPointerTrace ?? []),
            null,
            2,
          ),
        ).catch(() => {});
  throw error;
} finally {
  heldResponse?.end();
  if (application) {
    await application
      .evaluate(({ app }) => {
        app.exit(0);
      })
      .catch(() => {});
    await application.close().catch(() => {});
  }
  await new Promise((resolve) => server.close(resolve));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  await rm(root, { recursive: true, force: true });
}
