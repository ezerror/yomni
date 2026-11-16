import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import {
  mkdtemp,
  mkdir,
  readFile,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "yomni-host-error-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.yomni));
  expect(
    await page.evaluate(() => window.yomni.plugins.backgroundFailures()),
  ).toEqual([]);
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.dismissBackgroundFailure("missing"),
    ),
  ).toBeUndefined();
  expect(await page.evaluate(() => window.yomni.runs.list())).toEqual({
    ok: true,
    value: [],
  });
  const failure = await page.evaluate(async () => {
    return window.yomni.runs.enqueue({
      runId: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      projectId: "default",
      content: "queued",
    });
  });
  expect(failure).toEqual({
    ok: false,
    error: {
      message: "无效的追加指令",
      code: "INVALID_STATE",
      source: "session-input-queue",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() => window.yomni.projects.select("default")),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(() => window.yomni.projects.select("missing")),
  ).toEqual({
    ok: false,
    error: {
      code: "NOT_FOUND",
      source: "project-catalog",
      message: "项目不存在",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() => window.yomni.projects.remove("default")),
  ).toEqual({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "project-catalog",
      message: "默认项目不能移除",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.conversations.update("33333333-3333-4333-8333-333333333333", {
        title: "missing",
      }),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "session-update", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.conversations.update("33333333-3333-4333-8333-333333333333", {
        title: " ",
      }),
    ),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "session-update",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() => window.yomni.conversations.delete("invalid")),
  ).toEqual({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "session-delete",
      message: "无效的对话删除请求",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() => window.yomni.conversations.create("missing")),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "project-catalog", retryable: false },
  });
  expect(
    await page.evaluate(() => window.yomni.conversations.list("missing")),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "project-catalog", retryable: false },
  });
  expect(
    await page.evaluate(() => window.yomni.conversations.list("")),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "project-catalog",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() => window.yomni.conversations.get("invalid")),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "session-read", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.conversations.get("33333333-3333-4333-8333-333333333333"),
    ),
  ).toEqual({ ok: true, value: null });
  expect(
    await page.evaluate(() => window.yomni.plugins.remove("example.missing")),
  ).toEqual({
    ok: false,
    error: {
      code: "NOT_FOUND",
      source: "plugin-catalog",
      message: "Plugin not found",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.market.install("example.missing", "a".repeat(64)),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "CONFLICT", source: "plugin-market", retryable: true },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.market.rollback("example.missing", "a".repeat(64)),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-market", retryable: false },
  });
  expect(
    await page.evaluate(() => window.yomni.plugins.market.versions("BAD ID")),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "plugin-market", retryable: false },
  });
  const oversizedPackage = join(data, "oversized.tgz");
  await writeFile(oversizedPackage, "");
  await truncate(oversizedPackage, 64 * 1024 * 1024 + 1);
  await app.evaluate(({ dialog }, path) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [path] };
    };
  }, oversizedPackage);
  expect(
    await page.evaluate(() => window.yomni.plugins.market.importPackage()),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "plugin-market", retryable: false },
  });
  expect(
    await page.evaluate(() => window.yomni.plugins.importSkill("x".repeat(4001))),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "skill-import", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.revisions.install(
        "11111111-1111-4111-8111-111111111111",
      ),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-revision", retryable: false },
  });
  expect(
    await page.evaluate(() => window.yomni.plugins.revisions.list("BAD ID")),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-revision",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.revisions.previews(
        "11111111-1111-4111-8111-111111111111",
      ),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-revision", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.setEnabled("example.missing", true),
    ),
  ).toEqual({
    ok: false,
    error: {
      code: "NOT_FOUND",
      source: "plugin-catalog",
      message: "Plugin not found",
      retryable: false,
    },
  });
  const pluginDirectory = join(data, "typed-plugin");
  await mkdir(pluginDirectory);
  await writePluginPackage(join(pluginDirectory), {
    apiVersion: 1,
    id: "example.typed",
    name: "Typed IPC fixture",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    config: { label: { type: "string", title: "Label", default: "initial" } },
  });
  await writeFile(
    join(pluginDirectory, "index.cjs"),
    "exports.activate = async () => ({});\n",
  );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, pluginDirectory);
  expect(
    await page.evaluate(() => window.yomni.plugins.importDirectory()),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(() => window.yomni.plugins.importDirectory()),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-catalog",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.setEnabled("example.typed", true),
    ),
  ).toEqual({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-authorization",
      message:
        "Plugin confirmation expired or changed; reopen the confirmation",
      retryable: true,
    },
  });
  expect(
    await page.evaluate(() =>
      window.yomni.plugins.prepareEnable("example.missing", true),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-catalog", retryable: false },
  });
  const ticket = await page.evaluate(() =>
    window.yomni.plugins.prepareEnable("example.typed", true),
  );
  expect(ticket).toMatchObject({
    ok: true,
    value: { manifest: { id: "example.typed" } },
  });
  expect(
    await page.evaluate(
      (token) => window.yomni.plugins.setEnabled("example.typed", true, token),
      ticket.value.token,
    ),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(
      async () =>
        (await window.yomni.plugins.list("default")).plugins.find(
          (item) => item.manifest.id === "example.typed",
        )?.effectiveEnabled,
    ),
  ).toBe(true);
  const config = await page.evaluate(() =>
    window.yomni.plugins.config("example.typed"),
  );
  expect(config).toMatchObject({
    ok: true,
    value: { revision: expect.any(Number) },
  });
  expect(
    await page.evaluate(() => window.yomni.plugins.config("example.missing")),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-config", retryable: false },
  });
  expect(
    await page.evaluate(
      (revision) =>
        window.yomni.plugins.saveConfig({
          id: "example.typed",

          revision,
          overrides: { label: "updated" },
        }),
      config.value.revision,
    ),
  ).toEqual({ ok: true, value: undefined });
  expect(
    await page.evaluate(
      (revision) =>
        window.yomni.plugins.saveConfig({
          id: "example.typed",

          revision,
          overrides: { label: "stale" },
        }),
      config.value.revision,
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "CONFLICT", source: "plugin-config", retryable: true },
  });
  const compositionPath = join(data, "config.yml");
  const composition = await readFile(compositionPath, "utf8");
  await writeFile(compositionPath, "profiles: [\n");
  try {
    expect(
      await page.evaluate(() => window.yomni.plugins.remove("example.typed")),
    ).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
      },
    });
  } finally {
    await writeFile(compositionPath, composition);
  }
  expect(
    await page.evaluate(() => window.yomni.plugins.remove("example.typed")),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(async () =>
      (await window.yomni.plugins.list("default")).plugins.some(
        (item) => item.manifest.id === "example.typed",
      ),
    ),
  ).toBe(false);
  const directory = join(data, "sample-project");
  await mkdir(directory);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, directory);
  await page.evaluate(() => window.yomni.projects.importDirectory());
  const project = await page.evaluate(async () =>
    (await window.yomni.projects.list()).items.find(
      (item) => item.name === "sample-project",
    ),
  );
  expect(project).toBeTruthy();
  expect(
    await page.evaluate(
      (id) => window.yomni.projects.rename(id, "Renamed"),
      project.id,
    ),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate((id) => window.yomni.projects.select(id), project.id),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  const session = await page.evaluate(async (id) => {
    const draft = (await window.yomni.conversations.create(id)).value;
    return (
      await window.yomni.conversations.update(draft.id, {
        title: "Keep project",
      })
    ).value;
  }, project.id);
  expect(
    await page.evaluate((id) => window.yomni.projects.remove(id), project.id),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "project-lifecycle",
      retryable: false,
    },
  });
  expect((await page.evaluate(() => window.yomni.projects.list())).activeId).toBe(
    project.id,
  );
  await page.evaluate((id) => window.yomni.conversations.delete(id), session.id);
  expect(
    await page.evaluate((id) => window.yomni.projects.remove(id), project.id),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect((await page.evaluate(() => window.yomni.projects.list())).activeId).toBe(
    "default",
  );
  console.log("PASS: typed host errors survive Electron IPC and contextBridge");
} finally {
  await app?.close();
}
