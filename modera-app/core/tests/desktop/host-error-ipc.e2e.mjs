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

const data = await mkdtemp(join(tmpdir(), "modera-host-error-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  expect(
    await page.evaluate(() => window.modera.plugins.backgroundFailures()),
  ).toEqual([]);
  expect(
    await page.evaluate(() =>
      window.modera.plugins.dismissBackgroundFailure("missing"),
    ),
  ).toBeUndefined();
  expect(await page.evaluate(() => window.modera.runs.list())).toEqual({
    ok: true,
    value: [],
  });
  const failure = await page.evaluate(async () => {
    return window.modera.runs.enqueue({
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
    await page.evaluate(() => window.modera.projects.select("default")),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(() => window.modera.projects.select("missing")),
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
    await page.evaluate(() => window.modera.projects.remove("default")),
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
      window.modera.conversations.update(
        "33333333-3333-4333-8333-333333333333",
        { title: "missing" },
      ),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "session-update", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.modera.conversations.update(
        "33333333-3333-4333-8333-333333333333",
        { title: " " },
      ),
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
    await page.evaluate(() => window.modera.conversations.delete("invalid")),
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
    await page.evaluate(() => window.modera.conversations.create("missing")),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "project-catalog", retryable: false },
  });
  expect(
    await page.evaluate(() => window.modera.conversations.list("missing")),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "project-catalog", retryable: false },
  });
  expect(
    await page.evaluate(() => window.modera.conversations.list("")),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "project-catalog",
      retryable: false,
    },
  });
  expect(
    await page.evaluate(() => window.modera.conversations.get("invalid")),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "session-read", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.modera.conversations.get("33333333-3333-4333-8333-333333333333"),
    ),
  ).toEqual({ ok: true, value: null });
  expect(
    await page.evaluate(() => window.modera.plugins.remove("example.missing")),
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
      window.modera.plugins.market.install("example.missing", "a".repeat(64)),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "CONFLICT", source: "plugin-market", retryable: true },
  });
  expect(
    await page.evaluate(() =>
      window.modera.plugins.market.rollback("example.missing", "a".repeat(64)),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-market", retryable: false },
  });
  expect(
    await page.evaluate(() => window.modera.plugins.market.versions("BAD ID")),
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
    await page.evaluate(() => window.modera.plugins.market.importPackage()),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "plugin-market", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.modera.plugins.importSkill("x".repeat(4001)),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "INVALID_STATE", source: "skill-import", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.modera.plugins.revisions.install(
        "11111111-1111-4111-8111-111111111111",
      ),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-revision", retryable: false },
  });
  expect(
    await page.evaluate(() => window.modera.plugins.revisions.list("BAD ID")),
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
      window.modera.plugins.revisions.previews(
        "11111111-1111-4111-8111-111111111111",
      ),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-revision", retryable: false },
  });
  expect(
    await page.evaluate(() =>
      window.modera.plugins.setEnabled("example.missing", null, true),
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
    await page.evaluate(() => window.modera.plugins.importDirectory()),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(() => window.modera.plugins.importDirectory()),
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
      window.modera.plugins.setEnabled("example.typed", null, true),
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
      window.modera.plugins.prepareEnable("example.missing", null, true),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-catalog", retryable: false },
  });
  const ticket = await page.evaluate(() =>
    window.modera.plugins.prepareEnable("example.typed", null, true),
  );
  expect(ticket).toMatchObject({
    ok: true,
    value: { manifest: { id: "example.typed" } },
  });
  expect(
    await page.evaluate(
      (token) =>
        window.modera.plugins.setEnabled("example.typed", null, true, token),
      ticket.value.token,
    ),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(
      async () =>
        (await window.modera.plugins.list("default")).plugins.find(
          (item) => item.manifest.id === "example.typed",
        )?.effectiveEnabled,
    ),
  ).toBe(true);
  const config = await page.evaluate(() =>
    window.modera.plugins.config("example.typed", null),
  );
  expect(config).toMatchObject({
    ok: true,
    value: { revision: expect.any(Number) },
  });
  expect(
    await page.evaluate(() =>
      window.modera.plugins.config("example.missing", null),
    ),
  ).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "plugin-config", retryable: false },
  });
  expect(
    await page.evaluate(
      (revision) =>
        window.modera.plugins.saveConfig({
          id: "example.typed",
          projectId: null,
          revision,
          overrides: { label: "updated" },
        }),
      config.value.revision,
    ),
  ).toEqual({ ok: true, value: undefined });
  expect(
    await page.evaluate(
      (revision) =>
        window.modera.plugins.saveConfig({
          id: "example.typed",
          projectId: null,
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
      await page.evaluate(() => window.modera.plugins.remove("example.typed")),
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
    await page.evaluate(() => window.modera.plugins.remove("example.typed")),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate(async () =>
      (await window.modera.plugins.list("default")).plugins.some(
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
  await page.evaluate(() => window.modera.projects.importDirectory());
  const project = await page.evaluate(async () =>
    (await window.modera.projects.list()).items.find(
      (item) => item.name === "sample-project",
    ),
  );
  expect(project).toBeTruthy();
  expect(
    await page.evaluate(
      (id) => window.modera.projects.rename(id, "Renamed"),
      project.id,
    ),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    await page.evaluate((id) => window.modera.projects.select(id), project.id),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  const session = await page.evaluate(async (id) => {
    const draft = (await window.modera.conversations.create(id)).value;
    return (
      await window.modera.conversations.update(draft.id, {
        title: "Keep project",
      })
    ).value;
  }, project.id);
  expect(
    await page.evaluate((id) => window.modera.projects.remove(id), project.id),
  ).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "project-lifecycle",
      retryable: false,
    },
  });
  expect(
    (await page.evaluate(() => window.modera.projects.list())).activeId,
  ).toBe(project.id);
  await page.evaluate(
    (id) => window.modera.conversations.delete(id),
    session.id,
  );
  expect(
    await page.evaluate((id) => window.modera.projects.remove(id), project.id),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(
    (await page.evaluate(() => window.modera.projects.list())).activeId,
  ).toBe("default");
  console.log("PASS: typed host errors survive Electron IPC and contextBridge");
} finally {
  await app?.close();
}
