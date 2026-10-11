import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "df-memory-delete-"));
const artifacts = resolve("artifacts/desktop", `memory-delete-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const server = createServer(async (request, response) => {
  for await (const _ of request) {
    /* controlled model fixture */
  }
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    'data: {"choices":[{"delta":{"content":"Session ready"}}]}\n\ndata: [DONE]\n\n',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const state = await page.evaluate(async (baseUrl) => {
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
    const profile = await api.models.saveProfile({
      name: "delete-fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
    const attachments = await api.attachments.upload(
      ["retain", "forget", "survivor"].map((name) => ({
        name: `${name}.txt`,
        bytes: new TextEncoder().encode(`private ${name} attachment`),
      })),
    );
    return {
      projectId,
      profileId: profile.id,
      attachments: Object.fromEntries(
        attachments.map((item) => [item.name.split(".")[0], item.id]),
      ),
    };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  const sessions = {};
  for (const name of ["retain", "forget", "survivor"]) {
    sessions[name] = await page.evaluate(
      async ({ state, name }) => {
        const api = window.modera;
        const session = await api.conversations
          .create(state.projectId)
          .then((result) => result.value);
        window.deleteEvents = [];
        api.runs.onEvent((event) => window.deleteEvents.push(event));
        await api.runs.start({
          projectId: state.projectId,
          sessionId: session.id,
          content: `Delete fixture ${name}`,
          attachmentIds: [state.attachments[name]],
          selection: {
            profileId: state.profileId,
            model: "fixture",
            reasoningEffort: "none",
          },
        });
        return session.id;
      },
      { state, name },
    );
    await page.waitForFunction(
      (id) =>
        window.deleteEvents.some(
          (event) => event.type === "run.completed" && event.sessionId === id,
        ),
      sessions[name],
    );
    if (name !== "survivor")
      await page.evaluate(
        async ({ name, id }) => {
          const request = {
            id: "modera.memory.panel",
            sessionId: id,
            locale: "zh-CN",
          };
          await window.modera.plugins.uiRequest({
            ...request,
            action: { id: "addGlobal", value: `${name} global preference` },
          });
          await window.modera.plugins.uiRequest({
            ...request,
            action: { id: "addProject", value: `${name} project convention` },
          });
        },
        { name, id: sessions[name] },
      );
  }
  await page.reload();
  for (const name of ["retain", "forget"]) {
    if (name === "forget")
      await page.evaluate(
        (projectId) =>
          window.modera.plugins.setEnabled("modera.memory", projectId, false),
        state.projectId,
      );
    const row = page.locator(".conversation-row").filter({
      has: page.getByRole("button", {
        name: `Delete fixture ${name}`,
        exact: true,
      }),
    });
    await row.locator("summary").click();
    await row.getByRole("button", { name: "删除", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "删除", exact: true });
    await expect(dialog.getByRole("checkbox")).not.toBeChecked();
    if (name === "forget") await dialog.getByRole("checkbox").check();
    await page.screenshot({ path: join(artifacts, `${name}-choice.png`) });
    await dialog.getByRole("button", { name: "删除", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(row).toHaveCount(0);
    if (name === "forget") {
      const pending = JSON.parse(
        await readFile(
          join(data, "sessions/conversations", `${sessions[name]}.json`),
          "utf8",
        ),
      );
      expect(pending.pendingPluginCleanup.owners).toContain("modera.memory");
      await page.evaluate(async (projectId) => {
        const plan = await window.modera.plugins.prepareEnable(
          "modera.memory",
          projectId,
          true,
        );
        await window.modera.plugins.setEnabled(
          "modera.memory",
          projectId,
          true,
          plan.value.token,
        );
      }, state.projectId);
      // First capability access after reactivation must not expose forgotten records.
      const first = await page.evaluate(
        (id) =>
          window.modera.plugins.uiRequest({
            id: "modera.memory.panel",
            sessionId: id,
            locale: "zh-CN",
          }),
        sessions.survivor,
      );
      expect(JSON.stringify(first)).not.toContain("forget global preference");
      expect(JSON.stringify(first)).not.toContain("forget project convention");
    }
    await expect
      .poll(async () => {
        const record = JSON.parse(
          await readFile(
            join(data, "sessions/conversations", `${sessions[name]}.json`),
            "utf8",
          ),
        );
        return {
          deleted: !!record.deletedAt,
          choice: record.pendingPluginCleanup?.forgetDerivedData,
          pending: record.pendingPluginCleanup?.owners,
        };
      })
      .toEqual({ deleted: true, choice: name === "forget", pending: [] });
    const erased = JSON.parse(
      await readFile(
        join(data, "sessions/conversations", `${sessions[name]}.json`),
        "utf8",
      ),
    );
    expect(erased.messages).toEqual([]);
    expect(erased.pendingAttachmentCleanup).toEqual([]);
    expect(erased.title).not.toContain("Delete fixture");
    await expect(
      readFile(join(data, "events", `${sessions[name]}.jsonl`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(join(data, "attachments", state.attachments[name], "data")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }
  const view = await page.evaluate(
    (id) =>
      window.modera.plugins.uiRequest({
        id: "modera.memory.panel",
        sessionId: id,
        locale: "zh-CN",
      }),
    sessions.survivor,
  );
  expect(JSON.stringify(view)).toContain("retain global preference");
  expect(JSON.stringify(view)).toContain("retain project convention");
  expect(JSON.stringify(view)).not.toContain("forget global preference");
  expect(JSON.stringify(view)).not.toContain("forget project convention");
  expect(
    await readFile(
      join(data, "attachments", state.attachments.survivor, "data"),
      "utf8",
    ),
  ).toBe("private survivor attachment");
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        data,
        sessions,
        retained: true,
        forgotten: true,
        durableAcknowledgements: true,
        conversationPayloadErased: true,
        attachmentsErased: true,
      },
      null,
      2,
    ),
  );
  console.log("Memory deletion desktop passed", data, artifacts);
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
