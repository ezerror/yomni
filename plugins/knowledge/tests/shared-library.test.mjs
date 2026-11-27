import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";
import { pluginFixture } from "./plugin-fixture.mjs";

test("retrieval searches project/shared libraries and honours a conversation's selected library", async () => {
  const h = await pluginFixture();
  try {
    const a = (
      await h.act("createLibrary", { area: "project", name: "项目甲" })
    ).libraryId;
    await h.act("import", {
      title: "项目甲.md",
      content: "共同暗号风铃，项目甲",
    });
    const b = (
      await h.act("createLibrary", { area: "project", name: "项目乙" })
    ).libraryId;
    await h.act("import", {
      title: "项目乙.md",
      content: "共同暗号风铃，项目乙",
    });
    const shared = (
      await h.act("createLibrary", { area: "shared", name: "公共规范" })
    ).libraryId;
    await h.act("import", { title: "共享.md", content: "共同暗号风铃，共享" });
    const selector = h.plugin.renderers[1],
      session = h.context("project-a", "session-a");
    const choose = async (value) =>
      selector.act({ id: "choose", value }, session);
    const search = () =>
      h.provider.invoke("knowledge_search", { query: "共同暗号" }, session);
    assert.equal((await search()).status, "unavailable");
    const initial = await selector.render({}, session);
    assert.equal(initial.data.active, false);
    assert.ok(
      initial.children[0].groups.every((group) =>
        group.options.every((option) => option.value !== "none"),
      ),
    );
    await choose("all");
    assert.equal((await search()).matches.length, 3);
    await choose("project");
    assert.deepEqual(
      new Set((await search()).matches.map((item) => item.library)),
      new Set([a, b]),
    );
    await choose(shared);
    assert.deepEqual(
      (await search()).matches.map((item) => item.library),
      [shared],
    );
    await selector.act({ id: "disable" }, session);
    assert.equal((await search()).status, "unavailable");
    await choose(a);
    await h.act("deleteLibrary", a);
    assert.equal((await search()).status, "unavailable");
    await assert.rejects(
      () =>
        selector.act(
          { id: "choose", value: b },
          h.context("project-b", "session-b"),
        ),
      /不存在/,
    );
    const otherSession = h.context("project-b", "session-b");
    await selector.act({ id: "choose", value: "all" }, otherSession);
    const other = await h.provider.invoke(
      "knowledge_search",
      { query: "共同暗号" },
      otherSession,
    );
    assert.deepEqual(
      other.matches.map((item) => item.library),
      [shared],
    );
    const widget = await selector.render({}, session);
    assert.equal(widget.children[0].type, "choice-list");
    assert.equal(widget.children[0].groups.length, 3);
    assert.equal(widget.children[0].selectedValue, a);
  } finally {
    await h.close();
  }
});

test("edits during a run preserve its original retrieval scope", async () => {
  let run;
  const h = await pluginFixture({
    host: { services: { workflowQuery: { call: async () => ({ run }) } } },
  });
  try {
    const session = h.context("project-a", "session-a");
    const selector = h.plugin.renderers[1];
    const choose = (value) => selector.act({ id: "choose", value }, session);
    const search = (runId) =>
      h.provider.invoke(
        "knowledge_search",
        { query: "fixture" },
        { ...session, runId },
      );
    await choose("shared");
    run = { runId: "current-run", status: "running" };
    await choose("project");
    assert.equal((await search("next-run")).status, "ok");
    assert.equal(
      (await selector.render({}, session)).children[0].selectedValue,
      "project",
    );
    await selector.act({ id: "disable" }, session);
    assert.equal((await search("current-run")).status, "ok");
    assert.equal((await search("next-run")).status, "unavailable");
  } finally {
    await h.close();
  }
});

test("conversation retrieval can request embeddings and falls back when the model is disabled", async (t) => {
  const policy = new AsyncLocalStorage();
  const model = { id: "provider/vector", label: "Vector", provider: "Fixture" };
  let enabled = true;
  const h = await pluginFixture({
    host: {
      withCallPolicy: (value, operation) => policy.run(value, operation),
      services: {
        backgroundCatalog: { call: async () => (enabled ? [model] : []) },
        backgroundInference: {
          call: async (_method, { texts }) => {
            const budget = policy.getStore()?.permissionBudget;
            if (budget && !budget.includes("yomni.models.generate")) {
              throw new Error("Tool call cannot use model inference");
            }
            if (!enabled) throw new Error("Embedding model is disabled");
            return texts.map(() => [1, 0]);
          },
        },
      },
    },
  });
  try {
    await h.act("createLibrary", { area: "project", name: "Release notes" });
    await h.act("import", {
      title: "Release.md",
      content: "Launch code cobaltclasp",
    });
    await h.act("setModel", model.id);
    await t.waitFor(async () => {
      assert.equal((await h.state()).vector.status, "ready");
    });

    const session = h.context("project-a", "session-a");
    await h.plugin.renderers[1].act({ id: "choose", value: "all" }, session);
    const search = (query) =>
      h.provider.invoke("knowledge_search", { query }, session);
    const semantic = await search("silentzeppelin");
    assert.equal(semantic.matches[0]?.title, "Release.md");
    assert.equal(semantic.matches[0]?.semanticScore, 1);

    enabled = false;
    assert.deepEqual((await search("silentzeppelin")).matches, []);
    const lexical = await search("cobaltclasp");
    assert.equal(lexical.matches[0]?.title, "Release.md");
    assert.equal(lexical.matches[0]?.semanticScore, undefined);
  } finally {
    await h.close();
  }
});

test("move/copy use explicit library destinations and preserve originals", async () => {
  const h = await pluginFixture();
  try {
    const a = (await h.act("createLibrary", { area: "project", name: "源库" }))
      .libraryId;
    const bytes = Buffer.from("文件正文：风铃。");
    const start = await h.act("originalBegin", {
      name: "原件.txt",
      mime: "text/plain",
      size: bytes.length,
    });
    const token = start.transfer.token;
    await h.act("originalAppend", {
      token,
      offset: 0,
      data: bytes.toString("base64"),
    });
    const doc = (
      await h.act("originalFinish", {
        token,
        title: "原件.txt",
        content: bytes.toString(),
        sections: [{ label: "正文", line: 1 }],
      })
    ).selected;
    const b = (await h.act("createLibrary", { area: "shared", name: "目标库" }))
      .libraryId;
    await h.act("selectLibrary", a);
    await h.act("moveDocument", {
      id: doc.id,
      version: doc.version,
      libraryId: b,
      folderId: "",
    });
    assert.equal((await h.state()).documents.length, 0);
    let s = await h.act("selectLibrary", b);
    assert.equal(s.documents.length, 1);
    const id = s.documents[0].id;
    await h.act("select", id);
    s = await h.act("originalRead", { id, offset: 0 });
    assert.deepEqual(Buffer.from(s.transfer.data, "base64"), bytes);
    await h.act("copyDocument", {
      id,
      version: s.selected.version,
      libraryId: a,
      folderId: "",
    });
    assert.equal((await h.act("selectLibrary", a)).documents.length, 1);
    await assert.rejects(() => h.act("setScope", "project"), /不支持/);
  } finally {
    await h.close();
  }
});
