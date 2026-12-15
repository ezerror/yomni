import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
  openFirstBot,
  openBotCreation,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const evidence = join(
  desktop,
  "artifacts/desktop",
  "question-attachments-" + Date.now(),
);
const profile = join(evidence, "profile"),
  repo = join(evidence, "project");
await Promise.all([
  mkdir(profile, { recursive: true }),
  mkdir(repo, { recursive: true }),
]);
const textFile = join(repo, "design-notes.txt"),
  imageFile = join(repo, "window.png");
await writeFile(textFile, "Attachment fixture text, Q-4792.\n");
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0ioAAAAASUVORK5CYII=";
await writeFile(imageFile, Buffer.from(png, "base64"));
const config = join(evidence, "config.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const firstTitle = "Attach the design notes",
  secondTitle = "Attach the window image";
const questions = [firstTitle, secondTitle].map((title, i) => ({
  id: "q" + i,
  title,
  options: [],
  freeText: true,
  skippable: false,
}));
const delivered = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  if (!raw) return res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
  const body = JSON.parse(raw);
  const advertised = body.tools?.some(
    (t) => t.function?.name === "ask_user_question",
  );
  const answered = body.messages?.some(
    (m) =>
      m.role === "tool" &&
      JSON.stringify(m.content).includes("design-notes.txt"),
  );
  if (answered) delivered.push(body.messages);
  const delta =
    advertised && !answered
      ? {
          tool_calls: [
            {
              index: 0,
              id: "ask-" + randomUUID(),
              type: "function",
              function: {
                name: "ask_user_question",
                arguments: JSON.stringify({ questions }),
              },
            },
          ],
        }
      : { content: "Files received." };
  if (!body.stream)
    return res.end(
      JSON.stringify({
        id: "reply",
        choices: [
          {
            index: 0,
            message: { role: "assistant", ...delta },
            finish_reason: delta.tool_calls ? "tool_calls" : "stop",
          },
        ],
      }),
    );
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [value, reason] of [
    [delta, null],
    [{}, delta.tool_calls ? "tool_calls" : "stop"],
  ])
    res.write(
      "data: " +
        JSON.stringify({
          choices: [{ index: 0, delta: value, finish_reason: reason }],
        }) +
        "\n\n",
    );
  res.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
let app,
  page,
  logs = "";
const call = (alias, method, input = {}, scope = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
    { scope },
  );
const snap = (file) =>
  page.screenshot({
    path: join(evidence, file + ".png"),
    animations: "disabled",
  });
const openDialog = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AttachmentDialog {
  const int FileNameControl = 1148;
  const int OpenButton = 1;
  const uint SetText = 0x000C;
  const uint Command = 0x0111;

  public delegate bool EnumWindow(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumWindow callback, IntPtr data);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr hwnd, int id);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hwnd);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr first, string text);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr first, IntPtr second);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder target,int size);

  static string ClassName(IntPtr hwnd) {
    var name = new StringBuilder(64);
    GetClassName(hwnd, name, name.Capacity);
    return name.ToString();
  }

  public static IntPtr Find(uint process) {
    var result = IntPtr.Zero;
    EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid != process || !IsWindowVisible(hwnd) || ClassName(hwnd) != "#32770") return true;
      if (result != IntPtr.Zero) {
        // Do not guess when more than one dialog is open in the test process.
        result = IntPtr.Zero;
        return false;
      }
      result = hwnd;
      return true;
    }, IntPtr.Zero);
    return result;
  }

  public static bool SelectFile(IntPtr dialog, string path) {
    var edit = IntPtr.Zero;
    EnumChildWindows(dialog, delegate(IntPtr hwnd, IntPtr unused) {
      if (ClassName(hwnd) != "Edit") return true;
      for (var current = hwnd; current != IntPtr.Zero && current != dialog; current = GetParent(current)) {
        if (GetDlgCtrlID(current) != FileNameControl) continue;
        edit = hwnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    var button = GetDlgItem(dialog, OpenButton);
    if (edit == IntPtr.Zero || button == IntPtr.Zero) return false;
    if (SendMessage(edit, SetText, IntPtr.Zero, path) == IntPtr.Zero) return false;
    return PostMessage(dialog, Command, new IntPtr(OpenButton), button);
  }
}
'@
$deadline = [DateTime]::UtcNow.AddSeconds(16)
while ([DateTime]::UtcNow -lt $deadline) {
  $dialog = [AttachmentDialog]::Find([uint32]$env:YOMNI_QA_DIALOG_PROCESS)
  if ($dialog -ne [IntPtr]::Zero -and [AttachmentDialog]::SelectFile($dialog,$env:YOMNI_QA_DIALOG_FILE)) {
    exit 0
  }
  Start-Sleep -Milliseconds 150
}
throw "Could not select the fixture file in the isolated Electron file dialog."
`;
async function choose(form, file) {
  const button = form.getByRole("button", {
    name: /^Attach files$|^添加附件$/,
  });
  await expect(button).toBeVisible();
  if (
    process.platform === "win32" &&
    process.env.YOMNI_QA_FILE_DIALOG_FIXTURE !== "1"
  ) {
    const pid = await app.evaluate(() => process.pid);
    const picker = promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(openDialog, "utf16le").toString("base64"),
      ],
      {
        windowsHide: true,
        timeout: 28000,
        env: {
          ...process.env,
          YOMNI_QA_DIALOG_PROCESS: String(pid),
          YOMNI_QA_DIALOG_FILE: file,
        },
      },
    );
    await Promise.all([
      picker.catch((error) => {
        const detail = error.killed ? "the helper timed out" : error.stderr;
        throw new Error("Native file picker helper failed: " + detail);
      }),
      button.click(),
    ]);
  } else {
    await app.evaluate(({ dialog }, path) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original;
        return { canceled: false, filePaths: [path] };
      };
    }, file);
    await button.click();
  }
  await expect(form.getByText(basename(file), { exact: true })).toBeVisible();
}
async function answer(form, label, inspectDraft) {
  await expect(form.getByText(firstTitle, { exact: true }).first()).toBeVisible(
    { timeout: 40000 },
  );
  await choose(form, textFile);
  await inspectDraft?.();
  await snap(label + "-first");
  await form.getByRole("button", { name: /^Continue$|^继续$|^Next$|^下一题$/ }).click();
  await expect(
    form.getByText(secondTitle, { exact: true }).first(),
  ).toBeVisible();
  await expect(form.getByText("design-notes.txt", { exact: true })).toHaveCount(
    0,
  );
  await choose(form, imageFile);
  await snap(label + "-second");
  await form.getByRole("button", { name: /^Finish$|^完成$|^Submit answers$|^提交回答$/ }).click();
}
try {
  app = await _electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (data) => {
      logs = (logs + data).slice(-220000);
    });
  page = await workbenchPage(app);
  page.setDefaultTimeout(16000);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  await call("projectOperations", "importDirectory", {
    path: repo,
    displayName: "Attachment QA",
  });
  const project = (await call("projects", "list")).items.find(
    (p) => p.name === "Attachment QA",
  );
  await call("projectOperations", "select", { id: project.id });
  await call("toolsManagement", "setApprovalMode", {projectId:project.id,access:"review"});
  const model = await call("modelOperations", "save", {
    name: "Attachment fixture",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    apiKey: "fixture",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  const selection = {
    profileId: model.id,
    model: "fixture",
    reasoningEffort: "none",
  };
  await call("modelOperations", "setDefault", { selection });
  await call("toolsManagement", "setLoadingMode", {
    tools: ["ask_user_question"],
    mode: "resident",
  });
  const run = async (label) => {
    const { id } = await call(
      "workflowWrite",
      "create",
      { args: [project.id] },
      { projectId: project.id },
    );
    await call(
      "runsCommands",
      "start",
      {
        args: [
          { projectId: project.id, sessionId: id, content: label, selection },
        ],
      },
      { projectId: project.id, sessionId: id },
    );
    return id;
  };
  const card = await run("Tool card attachment QA");
  await page.reload();
  await page
    .getByRole("button", { name: "Tool card attachment QA", exact: true })
    .first()
    .click();
  await answer(
    page.locator(".yomni-question-interaction:visible").last(),
    "tool-card",
  );
  await expect.poll(() => delivered.length, { timeout: 30000 }).toBe(1);
  const historical = await call("workflowQuery", "get", { args: [card] });
  const values = JSON.parse(
    historical.messages.find(
      (m) => m.role === "tool" && m.content.includes("design-notes.txt"),
    ).content,
  );
  assert.deepEqual(
    values.responses.map((r) => r.attachments.map((a) => a.name)),
    [["design-notes.txt"], ["window.png"]],
  );
  await run("Inbox attachment QA");
  await page
    .locator('[data-workbench-id="yomni.notifications.inbox"]')
    .first()
    .click();
  const inbox = page.locator(".inbox-workbench:visible");
  await inbox
    .locator(".yomni-inbox-item")
    .filter({ hasText: firstTitle })
    .first()
    .click();
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 890, 700);
  await answer(inbox.locator(".yomni-inbox-detail"), "inbox", async () => {
    await page
      .getByRole("button", { name: "Inbox attachment QA", exact: true })
      .first()
      .click();
    await expect(
      page
        .locator(".yomni-question-interaction:visible")
        .last()
        .getByText("design-notes.txt", { exact: true }),
    ).toBeVisible();
    await page
      .locator('[data-workbench-id="yomni.notifications.inbox"]')
      .first()
      .click();
    if (
      !(await inbox
        .locator(".yomni-inbox-detail")
        .getByText(firstTitle, { exact: true })
        .isVisible())
    )
      await inbox
        .locator(".yomni-inbox-item")
        .filter({ hasText: firstTitle })
        .first()
        .click();
    await expect(
      inbox
        .locator(".yomni-inbox-detail")
        .getByText("design-notes.txt", { exact: true }),
    ).toBeVisible();
  });
  await expect.poll(() => delivered.length, { timeout: 30000 }).toBe(2);
  await resizeNativeWorkbench(app, page, 1180, 820);
  await openFirstBot(page);
  for (const name of ["Designer", "Reviewer"]) {
    await openBotCreation(page, "New companion");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog
      .getByLabel("Standing instructions", { exact: true })
      .fill("Ask the user for the design notes.");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await openBotCreation(page, "New group chat");
  await page.getByLabel("Group name", { exact: true }).fill("Design review");
  const editor = page.locator(".yomni-group-editor");
  for (const name of ["Designer", "Reviewer"])
    await editor.getByRole("button", { name, exact: true }).click();
  await editor
    .getByRole("button", { name: "Create group", exact: true })
    .click();
  const group = page.getByRole("region", {
    name: "Design review",
    exact: true,
  });
  const composer = group.getByLabel("Message group", { exact: true });
  await composer.fill("@Des");
  await group.getByRole("option", { name: "Designer", exact: true }).click();
  await composer.press("End");
  await composer.pressSequentially(" Group attachment QA");
  await group.getByRole("button", { name: "Send", exact: true }).click();
  const groupQuestions = group.locator(".yomni-question-interaction:visible");
  const design = groupQuestions.filter({
    has: page.getByRole("heading", { name: firstTitle, exact: true }),
  });
  await choose(design, textFile);
  await snap("group-first");
  await design.getByRole("button", { name: /^Finish$|^完成$|^Submit answers$|^提交回答$/ }).click();
  const windowQuestion = groupQuestions.filter({
    has: page.getByRole("heading", { name: secondTitle, exact: true }),
  });
  await choose(windowQuestion, imageFile);
  await snap("group-second");
  await windowQuestion.getByRole("button", { name: /^Finish$|^完成$|^Submit answers$|^提交回答$/ }).click();
  await expect.poll(() => delivered.length, { timeout: 30000 }).toBe(3);
  for (const messages of delivered) {
    assert.ok(JSON.stringify(messages).includes("design-notes.txt"));
    assert.ok(JSON.stringify(messages).includes("data:image/png;base64,"));
  }
  console.log(evidence);
} catch (error) {
  console.error(evidence);
  await snap("failure").catch(() => {});
  await writeFile(
    join(evidence, "diagnostics.log"),
    logs +
      "\n" +
      (await page
        ?.locator("body")
        .innerText()
        .catch(() => "")),
  );
  throw error;
} finally {
  await app?.close().catch(() => {});
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
