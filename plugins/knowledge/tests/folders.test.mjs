import assert from "node:assert/strict";
import { test } from "node:test";
import { pluginFixture } from "./plugin-fixture.mjs";

test("nested folders allow sibling-local names and reject moves into self or descendants", async () => {
  const h = await pluginFixture();
  try {
    await h.act("createLibrary", { area: "project", name: "设计" });
    let s = await h.act("createFolder", { name: "入职" });
    const parent = s.folders[0].id;
    s = await h.act("createFolder", { name: "第一周", parentId: parent });
    const child = s.folders.find((item) => item.parentId === parent).id;
    await h.act("createFolder", { name: "第一周" });
    await assert.rejects(
      () => h.act("createFolder", { name: "第一周", parentId: parent }),
      /同名/,
    );
    await assert.rejects(
      () => h.act("moveFolder", { id: parent, parentId: child }),
      /自身或子目录/,
    );
    await assert.rejects(
      () => h.act("moveFolder", { id: parent, parentId: parent }),
      /自身或子目录/,
    );
    s = await h.act("openFolder", child);
    assert.equal(s.folderId, child);
    const doc = (await h.act("create")).selected;
    assert.equal(doc.folderId, child);
    s = await h.act("openFolder", "");
    assert.equal(s.documents.length, 1);
    assert.equal(s.libraries[0].folderCounts[parent], 1);
    await h.act("moveDocument", {
      id: doc.id,
      version: doc.version,
      folderId: "",
    });
    await h
      .act("moveFolder", { id: child, parentId: "" })
      .catch((error) => assert.match(error.message, /同名/));
    s = await h.act("deleteFolder", parent);
    assert(!s.folders.some((item) => [parent, child].includes(item.id)));
    assert.equal(
      s.documents.length,
      1,
      "a document moved outside the subtree survives its deletion",
    );
    const restarted = await h.restart();
    assert.equal((await restarted.state()).documents.length, 1);
  } finally {
    await h.close();
  }
});

test("recursive folder deletion removes only documents in that subtree", async () => {
  const h = await pluginFixture();
  try {
    await h.act("createLibrary", { area: "project", name: "资料" });
    const rootDoc = (
      await h.act("import", { title: "根文档.md", content: "根内容" })
    ).selected;
    let state = await h.act("createFolder", { name: "父目录" });
    const parent = state.folders[0].id;
    state = await h.act("createFolder", { name: "子目录", parentId: parent });
    const child = state.folders.find((item) => item.parentId === parent).id;
    await h.act("openFolder", child);
    await h.act("import", { title: "子文档.md", content: "子内容" });
    state = await h.act("deleteFolder", parent);
    assert.deepEqual(
      state.documents.map((doc) => doc.id),
      [rootDoc.id],
    );
    assert.deepEqual(state.folders, []);
    assert.equal(state.folderId, "");
  } finally {
    await h.close();
  }
});
