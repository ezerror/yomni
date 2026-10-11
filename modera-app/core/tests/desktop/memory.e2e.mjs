import { _electron as electron } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-memory-desktop-"));
const artifacts = resolve("artifacts/desktop", `memory-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  const result = await page.evaluate(async () => {
    const api = window.modera;
    const projectId = (await api.projects.list()).activeId;
    const plan = await api.plugins.prepareEnable(
      "modera.memory",
      projectId,
      true,
    );
    await api.plugins.setEnabled(
      "modera.memory",
      projectId,
      true,
      plan.value.token,
    );
    const status = (await api.plugins.list(projectId)).plugins.find(
      (item) => item.manifest.id === "modera.memory",
    );
    const session = await api.conversations
      .create(projectId)
      .then((result) => result.value);
    const request = {
      id: "modera.memory.panel",
      sessionId: session.id,
      locale: "zh-CN",
    };
    await api.plugins.uiRequest({
      ...request,
      action: { id: "addGlobal", value: "默认中文回复" },
    });
    await api.plugins.uiRequest({
      ...request,
      action: { id: "addProject", value: "构建使用 pnpm" },
    });
    const view = await api.plugins.uiRequest(request);
    const next = await api.conversations
      .create(projectId)
      .then((result) => result.value);
    const restored = await api.plugins.uiRequest({
      ...request,
      sessionId: next.id,
    });
    await api.plugins.setEnabled("modera.memory", projectId, false);
    let disabled = false;
    try {
      await api.plugins.uiRequest(request);
    } catch {
      disabled = true;
    }
    return { status, view, restored, disabled };
  });
  assert.equal(result.status.state, "active");
  assert.match(JSON.stringify(result.view), /默认中文回复/);
  assert.match(JSON.stringify(result.restored), /构建使用 pnpm/);
  assert.equal(result.disabled, true);
  await writeFile(
    join(artifacts, "ipc-result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log("Memory desktop IPC passed", data);
} finally {
  await app?.close();
}
