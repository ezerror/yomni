import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const root = await mkdtemp(join(tmpdir(), "modera-canvas-ancestor-"));
const data = join(root, "profile"),
  project = join(root, "project");
const artifacts = resolve(
  "artifacts/desktop/canvas-ancestors",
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
        name: "Ancestor fixture",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Ancestor fixture complete answer." } }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application,
  page,
  stage = "launch";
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
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(20000);
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(application, page);
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Ancestor fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await expect(page.locator(".workspace.new-conversation")).toBeVisible();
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
  const iframe = page.locator(".composer-workbench-frame > iframe");
  await expect(iframe).toBeAttached();
  let frame = await (await iframe.elementHandle()).contentFrame();
  stage = "native-followup-ancestor-mention";
  await frame.evaluate(() =>
    window.moderaPlugin.action(
      "canvas.create",
      JSON.stringify({ title: "Ancestor reference scope" }),
    ),
  );
  await expect(frame.locator(".cv-turn")).toHaveCount(0);
  const freshInput = page.locator(
    ".workspace > .composer-with-accessory textarea",
  );
  await expect(freshInput).toBeVisible();
  await freshInput.fill("FOLLOWUP_SOURCE_A");
  await freshInput.press("Enter");
  await expect(frame.locator(".cv-turn")).toHaveCount(1);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "FOLLOWUP_SOURCE_A", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await page.locator(".native-detail-shell textarea").fill("FOLLOWUP_SOURCE_B");
  await page.locator(".native-detail-shell textarea").press("Enter");
  await expect(frame.locator(".cv-turn")).toHaveCount(2);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "FOLLOWUP_SOURCE_B", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const followupInput = page.locator(".native-detail-shell textarea");
  const followupRequests = requests.length;
  await followupInput.fill("@FOLLOWUP_SOURCE_A");
  await page
    .locator(".native-detail-shell .composer-mentions")
    .getByRole("option")
    .filter({ hasText: "FOLLOWUP_SOURCE_A" })
    .first()
    .click();
  await page
    .locator(".native-detail-shell")
    .getByRole("button", { name: "添加引用", exact: true })
    .click();
  await expect(
    page.locator(".native-detail-shell .attachment-chip"),
  ).toHaveCount(1);
  await followupInput.fill("NATIVE_ANCESTOR_MENTION_FOLLOWUP");
  await page
    .locator(".native-detail-shell .native-context-preview summary")
    .click();
  await expect(
    page.locator(".native-detail-shell .native-context-preview pre"),
  ).toContainText("FOLLOWUP_SOURCE_B");
  const followupPreview = await page
    .locator(".native-detail-shell .native-context-preview pre")
    .textContent();
  for (const question of ["FOLLOWUP_SOURCE_A", "FOLLOWUP_SOURCE_B"])
    assert.equal(followupPreview.split(`Question:\n${question}`).length - 1, 1);
  assert.equal(requests.length, followupRequests);
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await page.screenshot({
    path: join(artifacts, "native-ancestor-mention-preview.png"),
  });
  await followupInput.press("Enter");
  await expect(frame.locator(".cv-turn")).toHaveCount(3);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, followupRequests + 1);
  const transcripts = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.transcripts;
  assert.equal(transcripts.length, 1);
  const conversation = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    transcripts[0].sessionId ?? transcripts[0].id,
  );
  assert.equal(conversation.ok, true);
  const questions = conversation.value.messages.filter(
    (message) => message.role === "user",
  );
  assert.equal(questions.length, 3);
  assert.equal(
    questions.at(-1).contextInput,
    "NATIVE_ANCESTOR_MENTION_FOLLOWUP",
  );
  const followupRequest = requests
    .at(-1)
    .messages.map((message) =>
      typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content),
    )
    .join("\n");
  for (const question of ["FOLLOWUP_SOURCE_A", "FOLLOWUP_SOURCE_B"])
    assert.equal(followupRequest.split(`Question:\n${question}`).length - 1, 1);
  await writeFile(
    join(artifacts, "native-ancestor-mention-result.json"),
    JSON.stringify(
      {
        ordinaryFollowup: true,
        sameNativeSession: true,
        originalInput: true,
        noPrivateDraft: true,
        previewAncestorOnce: true,
        requestAncestorOnce: true,
        requestsAdded: 1,
      },
      null,
      2,
    ),
  );
  stage = "native-followup-independent-mention";
  const originalSessionId = transcripts[0].sessionId;
  const canvasState = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data;
  const canvasId = canvasState.canvasId;
  const independentDraftId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await frame.evaluate(
    (input) =>
      window.moderaPlugin.action("drafts.create", JSON.stringify(input)),
    { canvasId, draftId: independentDraftId, x: 600, y: 100, sources: [] },
  );
  await frame
    .locator(`[data-id="draft:${independentDraftId}"]`)
    .getByRole("button", { name: "编辑问题", exact: true })
    .click();
  const inlineInput = page.locator(".composer-workbench-slot textarea");
  await inlineInput.fill("INDEPENDENT_SOURCE");
  await inlineInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn")).toHaveCount(4);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", {
      name: "NATIVE_ANCESTOR_MENTION_FOLLOWUP",
      exact: true,
    })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const beforeMerge = requests.length;
  await page
    .locator(".native-detail-shell textarea")
    .fill("MERGE_QUESTION @INDEPENDENT_SOURCE");
  await page
    .locator(".native-detail-shell .composer-mentions")
    .getByRole("option")
    .filter({ hasText: "INDEPENDENT_SOURCE" })
    .first()
    .click();
  await page
    .locator(".native-detail-shell")
    .getByRole("button", { name: "添加引用", exact: true })
    .click();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(inlineInput).toBeVisible();
  await expect(inlineInput).toHaveValue("MERGE_QUESTION ");
  await expect(inlineInput).toBeEnabled();
  const staged = (await frame.evaluate(() => window.moderaPlugin.snapshot()))
    .view.data.drafts[0];
  assert.equal(staged.sources.length, 2);
  assert.equal(staged.mentions.length, 1);
  const originalInputKey = `modera.composer.draft.v1:${encodeURIComponent(canvasState.projectId)}:${originalSessionId}:node:${["modera.canvas.workbench", canvasId, questions.at(-1).id].map(encodeURIComponent).join(":")}`;
  const clearedInput = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    originalInputKey,
  );
  assert.ok(
    !clearedInput ||
      (!clearedInput.input &&
        !clearedInput.attachments.length &&
        !clearedInput.references.length),
  );
  for (const source of staged.sources)
    await expect(
      frame.locator(
        `[data-id="draft-reference:${staged.id}:${source.source}"]`,
      ),
    ).toBeVisible();
  assert.equal(requests.length, beforeMerge);
  await page.screenshot({
    path: join(artifacts, "native-independent-mention-draft.png"),
  });
  await page
    .locator(".composer-workbench-slot .attachment-chip button")
    .click();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .drafts[0].sources.length,
    )
    .toBe(1);
  await expect(inlineInput).toBeEnabled();
  await inlineInput.fill("MERGE_QUESTION @INDEPENDENT_SOURCE");
  await page
    .locator(".composer-workbench-slot .composer-mentions")
    .getByRole("option")
    .filter({ hasText: "INDEPENDENT_SOURCE" })
    .first()
    .click();
  await page
    .locator(".composer-workbench-slot")
    .getByRole("button", { name: "添加引用", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await frame.evaluate(() => window.moderaPlugin.snapshot())).view.data
          .drafts[0].sources.length,
    )
    .toBe(2);
  await expect(inlineInput).toBeEnabled();
  await inlineInput.fill("MERGE_QUESTION");
  await page
    .locator(".composer-workbench-slot .native-context-preview summary")
    .click();
  await expect(
    page.locator(".composer-workbench-slot .native-context-preview pre"),
  ).toContainText("INDEPENDENT_SOURCE");
  const mergePreview = await page
    .locator(".composer-workbench-slot .native-context-preview pre")
    .textContent();
  const expectedQuestions = [
    "FOLLOWUP_SOURCE_A",
    "FOLLOWUP_SOURCE_B",
    "NATIVE_ANCESTOR_MENTION_FOLLOWUP",
    "INDEPENDENT_SOURCE",
  ];
  for (const question of expectedQuestions)
    assert.equal(mergePreview.split(`Question:\n${question}`).length - 1, 1);
  assert.equal(requests.length, beforeMerge);
  await inlineInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn")).toHaveCount(5);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeMerge + 1);
  const mergedData = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data;
  const mergeReceipt = mergedData.draftReceipts.find(
    (receipt) => receipt.draftId === staged.id,
  );
  assert.ok(mergeReceipt);
  assert.notEqual(mergeReceipt.sessionId, originalSessionId);
  const mergedConversation = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    mergeReceipt.sessionId,
  );
  assert.equal(mergedConversation.ok, true);
  assert.equal(mergedConversation.value.branchedFrom, undefined);
  assert.equal(
    mergedConversation.value.messages.filter(
      (message) => message.role === "user",
    ).length,
    1,
  );
  assert.equal(
    mergedConversation.value.messages.find(
      (message) => message.id === mergeReceipt.messageId,
    ).contextInput,
    "MERGE_QUESTION",
  );
  const mergeRequest = requests
    .at(-1)
    .messages.map((message) =>
      typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content),
    )
    .join("\n");
  for (const question of expectedQuestions)
    assert.equal(mergeRequest.split(`Question:\n${question}`).length - 1, 1);
  assert.equal(mergeReceipt.context.roots.length, 2);
  assert.equal(
    mergeReceipt.context.sources.filter((source) => source.kind === "node")
      .length,
    4,
  );
  await writeFile(
    join(artifacts, "native-independent-mention-result.json"),
    JSON.stringify(
      {
        stagedWithoutExecution: true,
        sameCanvas: true,
        inputPreserved: true,
        visibleRoots: 2,
        removingMentionPreservesBaseRoot: true,
        previewAndRequestEachSourceOnce: true,
        freshNativeSession: true,
        originalInput: true,
        receipt: mergeReceipt,
      },
      null,
      2,
    ),
  );
  stage = "native-followup-material-mention";
  const material = await frame.evaluate(async (canvasId) => {
    await window.moderaPlugin.action(
      "materials.auto",
      JSON.stringify({ canvasId, enabled: false }),
    );
    const [file] = await window.moderaPlugin.materials.upload([
      {
        name: "FollowupEvidence.txt",
        bytes: new TextEncoder().encode("INDEPENDENT_FOLLOWUP_MATERIAL_BODY"),
      },
    ]);
    await window.moderaPlugin.action(
      "materials.add",
      JSON.stringify({ canvasId, attachmentIds: [file.id], x: 1000, y: 100 }),
    );
    return {
      id: file.id,
      revision: (await window.moderaPlugin.materials.extract(file.id)).revision,
    };
  }, canvasId);
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "MERGE_QUESTION", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const beforeMaterial = requests.length;
  await page
    .locator(".native-detail-shell textarea")
    .fill("MATERIAL_FOLLOWUP @FollowupEvidence.txt");
  await page
    .locator(".native-detail-shell .composer-mentions")
    .getByRole("option")
    .filter({ hasText: "FollowupEvidence.txt" })
    .first()
    .click();
  await page
    .locator(".native-detail-shell")
    .getByRole("button", { name: "添加引用", exact: true })
    .click();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(inlineInput).toHaveValue("MATERIAL_FOLLOWUP ");
  await expect(inlineInput).toBeEnabled();
  const materialDraft = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.drafts[0];
  assert.equal(materialDraft.sources.length, 2);
  assert.ok(
    materialDraft.sources.some(
      (source) => source.source === `standalone:${material.id}`,
    ),
  );
  await expect(
    frame.locator(
      `[data-id="draft-reference:${materialDraft.id}:standalone:${material.id}"]`,
    ),
  ).toBeVisible();
  assert.equal(requests.length, beforeMaterial);
  await inlineInput.fill("MATERIAL_FOLLOWUP");
  await page
    .locator(".composer-workbench-slot .native-context-preview summary")
    .click();
  await expect(
    page.locator(".composer-workbench-slot .native-context-preview pre"),
  ).toContainText("INDEPENDENT_FOLLOWUP_MATERIAL_BODY");
  const materialPreview = await page
    .locator(".composer-workbench-slot .native-context-preview pre")
    .textContent();
  assert.equal(
    materialPreview.split("INDEPENDENT_FOLLOWUP_MATERIAL_BODY").length - 1,
    1,
  );
  await page.screenshot({
    path: join(artifacts, "native-followup-material-preview.png"),
  });
  await inlineInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn")).toHaveCount(6);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, beforeMaterial + 1);
  const finalData = (await frame.evaluate(() => window.moderaPlugin.snapshot()))
    .view.data;
  const materialReceipt = finalData.draftReceipts.find(
    (receipt) => receipt.draftId === materialDraft.id,
  );
  assert.ok(materialReceipt);
  assert.notEqual(materialReceipt.sessionId, mergeReceipt.sessionId);
  assert.ok(
    materialReceipt.context.sources.some(
      (source) =>
        source.kind === "material" &&
        source.source === `standalone:${material.id}` &&
        source.revision === material.revision,
    ),
  );
  assert.ok(
    finalData.materialSources.some(
      (source) =>
        source.attachmentId === material.id &&
        source.sessionId === materialReceipt.sessionId &&
        source.messageId === materialReceipt.messageId &&
        source.revision === material.revision,
    ),
  );
  assert.equal(
    JSON.stringify(requests.at(-1)).split("INDEPENDENT_FOLLOWUP_MATERIAL_BODY")
      .length - 1,
    1,
  );
  await writeFile(
    join(artifacts, "native-followup-material-result.json"),
    JSON.stringify(
      {
        sameCanvas: true,
        sourceEdgeVisible: true,
        inputPreserved: true,
        addedWithoutExecution: true,
        bodyOnce: true,
        freshSession: true,
        receipt: materialReceipt,
        material,
      },
      null,
      2,
    ),
  );
  stage = "native-inherited-material-followup";
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "MATERIAL_FOLLOWUP", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  const inheritedRequests = requests.length;
  await page
    .locator(".native-detail-shell textarea")
    .fill("INHERITED_MATERIAL_CONTINUE");
  await page
    .locator(".native-detail-shell .native-context-preview summary")
    .click();
  await expect(
    page.locator(".native-detail-shell .native-context-preview pre"),
  ).toContainText("INDEPENDENT_FOLLOWUP_MATERIAL_BODY");
  const inheritedPreview = await page
    .locator(".native-detail-shell .native-context-preview pre")
    .textContent();
  assert.equal(
    inheritedPreview.split("INDEPENDENT_FOLLOWUP_MATERIAL_BODY").length - 1,
    1,
  );
  assert.equal(requests.length, inheritedRequests);
  await page.screenshot({
    path: join(artifacts, "native-inherited-material-preview.png"),
  });
  await page.locator(".native-detail-shell textarea").press("Enter");
  await expect(frame.locator(".cv-turn")).toHaveCount(7);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, inheritedRequests + 1);
  assert.equal(
    JSON.stringify(requests.at(-1)).split("INDEPENDENT_FOLLOWUP_MATERIAL_BODY")
      .length - 1,
    1,
  );
  const inheritedSession = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    materialReceipt.sessionId,
  );
  assert.equal(inheritedSession.ok, true);
  assert.equal(
    inheritedSession.value.messages.filter((message) => message.role === "user")
      .length,
    2,
  );
  assert.equal(
    inheritedSession.value.messages
      .filter((message) => message.role === "user")
      .at(-1).contextInput,
    "INHERITED_MATERIAL_CONTINUE",
  );
  await writeFile(
    join(artifacts, "native-inherited-material-result.json"),
    JSON.stringify(
      {
        sameNativeSession: true,
        originalInput: true,
        previewAndRequestBodyOnce: true,
        requestsAdded: 1,
        inheritedRawRevision: material.revision,
      },
      null,
      2,
    ),
  );
  stage = "restore-native-followup-independent-reference";
  // Seed the documented scoped storage shape to represent an older saved detail input.
  const mention = staged.mentions[0];
  await page.evaluate(
    ({ key, mention }) =>
      localStorage.setItem(
        key,
        JSON.stringify({
          input: "RESTORED_MULTI_SOURCE_QUESTION",
          attachments: [],
          references: [
            {
              providerId: mention.providerId,
              resourceId: mention.resourceId,
              revision: mention.revision,
              title: "INDEPENDENT_SOURCE",
            },
          ],
        }),
      ),
    { key: originalInputKey, mention },
  );
  const beforeRestoration = requests.length;
  await page.reload();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  await expect(iframe).toBeAttached();
  frame = await (await iframe.elementHandle()).contentFrame();
  await expect(frame.locator(".cv-turn")).toHaveCount(7);
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", {
      name: "NATIVE_ANCESTOR_MENTION_FOLLOWUP",
      exact: true,
    })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await expect(frame.locator(".cv-draft")).toHaveCount(1);
  await expect(inlineInput).toHaveValue("RESTORED_MULTI_SOURCE_QUESTION");
  await expect(inlineInput).toBeEnabled();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  const restoredData = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data;
  assert.equal(restoredData.drafts[0].sources.length, 2);
  assert.equal(requests.length, beforeRestoration);
  const retiredInput = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    originalInputKey,
  );
  assert.ok(
    !retiredInput || (!retiredInput.input && !retiredInput.references.length),
  );
  await writeFile(
    join(artifacts, "restored-followup-reference-result.json"),
    JSON.stringify(
      {
        savedInputRestored: true,
        stagedExactlyOnce: restoredData.drafts.length === 1,
        graphRoots: 2,
        noModelRequest: true,
        oldInputRetired: true,
      },
      null,
      2,
    ),
  );
  stage = "inherited-material-explicit-exclusion";
  await frame
    .locator(`[data-id="draft:${restoredData.drafts[0].id}"]`)
    .getByRole("button", { name: "取消草稿", exact: true })
    .click();
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  const inheritedQuestion = inheritedSession.value.messages
    .filter((message) => message.role === "user")
    .at(-1);
  const excludedDraftId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await frame.evaluate(
    (input) =>
      window.moderaPlugin.action("drafts.create", JSON.stringify(input)),
    {
      canvasId,
      draftId: excludedDraftId,
      x: 100,
      y: 3000,
      sources: [
        {
          source: `${materialReceipt.sessionId}:${inheritedQuestion.id}`,
          depth: "full",
          excluded: false,
        },
        { source: `standalone:${material.id}`, depth: "full", excluded: true },
      ],
    },
  );
  await frame
    .locator(`[data-id="draft:${excludedDraftId}"]`)
    .getByRole("button", { name: "编辑问题", exact: true })
    .click();
  await inlineInput.fill("EXCLUDED_INHERITED_MATERIAL");
  const excludedRequests = requests.length;
  await page
    .locator(".composer-workbench-slot .native-context-preview summary")
    .click();
  await expect(
    page.locator(".composer-workbench-slot .native-context-preview pre"),
  ).toContainText("INHERITED_MATERIAL_CONTINUE");
  await expect(
    page.locator(".composer-workbench-slot .native-context-preview pre"),
  ).not.toContainText("INDEPENDENT_FOLLOWUP_MATERIAL_BODY");
  assert.equal(requests.length, excludedRequests);
  await inlineInput.press("Enter");
  await expect(frame.locator(".cv-draft")).toHaveCount(0);
  await expect(frame.locator(".cv-turn")).toHaveCount(8);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, excludedRequests + 1);
  assert.ok(
    !JSON.stringify(requests.at(-1)).includes(
      "INDEPENDENT_FOLLOWUP_MATERIAL_BODY",
    ),
  );
  const excludedReceipt = (
    await frame.evaluate(() => window.moderaPlugin.snapshot())
  ).view.data.draftReceipts.find(
    (receipt) => receipt.draftId === excludedDraftId,
  );
  assert.ok(excludedReceipt);
  assert.ok(
    !excludedReceipt.context.sources.some(
      (source) => source.kind === "material",
    ),
  );
  await frame.locator(".react-flow__controls-fitview").click();
  await frame
    .getByRole("article", { name: "EXCLUDED_INHERITED_MATERIAL", exact: true })
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await page
    .locator(".native-detail-shell textarea")
    .fill("EXCLUSION_PERSISTS_FOLLOWUP");
  await page
    .locator(".native-detail-shell .native-context-preview summary")
    .click();
  await expect(
    page.locator(".native-detail-shell .native-context-preview pre"),
  ).toContainText("EXCLUDED_INHERITED_MATERIAL");
  await expect(
    page.locator(".native-detail-shell .native-context-preview pre"),
  ).not.toContainText("INDEPENDENT_FOLLOWUP_MATERIAL_BODY");
  await page.screenshot({
    path: join(artifacts, "excluded-inherited-material-followup.png"),
  });
  await page.locator(".native-detail-shell textarea").press("Enter");
  await expect(frame.locator(".cv-turn")).toHaveCount(9);
  await expect(frame.locator(".cv-turn.running")).toHaveCount(0);
  assert.equal(requests.length, excludedRequests + 2);
  assert.ok(
    !JSON.stringify(requests.at(-1)).includes(
      "INDEPENDENT_FOLLOWUP_MATERIAL_BODY",
    ),
  );
  await writeFile(
    join(artifacts, "inherited-material-exclusion-result.json"),
    JSON.stringify(
      {
        explicitExclusionOverridesFullAncestry: true,
        excludedCaptureHasNoMaterial: true,
        exclusionPersistsInNativeFollowup: true,
        previewMatchesRequests: true,
        requestsAdded: 2,
      },
      null,
      2,
    ),
  );
  console.log(`Canvas ancestor mention passed: ${artifacts}`);
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ stage, error: String(error), requests }, null, 2),
  );
  throw error;
} finally {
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
