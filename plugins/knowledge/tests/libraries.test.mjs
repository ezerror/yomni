import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { pluginFixture } from "./plugin-fixture.mjs";

test("project owns multiple libraries and shared libraries do not expose other project libraries", async () => {
  const h = await pluginFixture();
  try {
    const a = (await h.act("createLibrary", { area: "project", name: "设计" }))
      .libraryId;
    const b = (await h.act("createLibrary", { area: "project", name: "研发" }))
      .libraryId;
    await h.act("import", { title: "研发.md", content: "项目机密口令风铃" });
    const shared = (
      await h.act("createLibrary", { area: "shared", name: "通用规范" })
    ).libraryId;
    await h.act("import", {
      title: "共享.md",
      content: "所有项目使用的共享资料",
    });
    assert.deepEqual(
      (await h.state()).libraries.map((item) => item.id),
      [a, b, shared],
    );
    assert.deepEqual(
      (await h.state("project-b")).libraries.map((item) => item.id),
      [shared],
    );
    await assert.rejects(
      () => h.act("selectLibrary", a, "project-b"),
      /不存在/,
    );
    const ownB = (
      await h.act(
        "createLibrary",
        { area: "project", name: "设计" },
        "project-b",
      )
    ).libraryId;
    assert.notEqual(ownB, a);
    await assert.rejects(
      () => h.act("createLibrary", { area: "project", name: "设计" }),
      /同名/,
    );
    const restarted = await h.restart();
    assert.equal((await restarted.state()).libraries.length, 3);
    await restarted.act("selectLibrary", b);
    assert.equal((await restarted.state()).documents[0].title, "研发.md");
  } finally {
    await h.close();
  }
});

test("fresh format deletes old documents/originals/indexes/choices and preserves new filesystem on restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "knowledge-reset-"));
  for (const name of ["projects", "indexes", "selections"]) {
    await mkdir(join(root, name), { recursive: true });
    await writeFile(join(root, name, "old-data.json"), "old-data");
  }
  await writeFile(join(root, "libraries.json"), "old-data");
  await writeFile(join(root, "unrelated-marker.txt"), "keep");
  const h = await pluginFixture({ root });
  try {
    for (const entry of ["projects", "indexes", "selections", "libraries.json"])
      await assert.rejects(() => access(join(root, entry)), { code: "ENOENT" });
    assert.equal(
      await readFile(join(root, "unrelated-marker.txt"), "utf8"),
      "keep",
    );
    assert.deepEqual((await h.state()).libraries, []);
    const library = (
      await h.act("createLibrary", { area: "project", name: "全新知识库" })
    ).libraryId;
    await h.act("import", { title: "新文档.md", content: "新结构资料" });
    const restarted = await h.restart();
    await restarted.act("selectLibrary", library);
    assert.equal((await restarted.state()).documents.length, 1);
  } finally {
    await h.close();
  }
});

test("library deletion removes documents and index even if an embedding request is in flight", async () => {
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const h = await pluginFixture({
    host: {
      services: {
        backgroundCatalog: {
          call: async (method) => {
            assert.equal(method, "listEmbeddings");
            return [{ id: "m", label: "m", provider: "fixture" }];
          },
        },
        backgroundInference: {
          call: async (method, input) => {
            assert.equal(method, "embed");
            entered();
            await new Promise((resolve) => {
              release = resolve;
            });
            return input.texts.map(() => [1, 0]);
          },
        },
      },
    },
  });
  try {
    const library = (
      await h.act("createLibrary", { area: "project", name: "待删除" })
    ).libraryId;
    await h.act("import", { title: "文档.md", content: "模型仍在处理中" });
    await h.act("setModel", "m");
    await started;
    await h.act("deleteLibrary", library);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await h.state()).libraries.length, 0);
    const hash = createHash("sha256").update(library).digest("hex");
    await assert.rejects(
      () => access(join(h.root, "filesystem/projects", hash)),
      { code: "ENOENT" },
    );
    await assert.rejects(
      () => access(join(h.root, "filesystem/indexes", hash + ".json")),
      { code: "ENOENT" },
    );
  } finally {
    release?.();
    await h.close();
  }
});

test("the empty workspace skips model discovery until a library can use it", async () => {
  let calls = 0;
  const h = await pluginFixture({ host: { services: { backgroundCatalog: {
    call: async () => { calls++; return [{ id: "test", label: "test", provider: "local" }]; },
  } } } });
  try {
    assert.deepEqual((await h.state()).vector.models, []);
    assert.equal(calls, 0);
    await h.act("createLibrary", { area: "project", name: "Library" });
    assert.equal((await h.state()).vector.models[0].id, "test");
  } finally {
    await h.close();
  }
});
