import { test } from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pluginFixture } from "./plugin-fixture.mjs";

test("inline attachments persist, stay document/project scoped and follow cross-library copy", async () => {
  const fixture = await pluginFixture();
  try {
    await fixture.act("createLibrary", { area: "project", name: "产品资料" });
    let state = await fixture.act("create");
    const library = state.libraryId,
      document = state.selected.id;
    const bytes = Buffer.from("persisted inline image bytes");
    const id = (
      await fixture.act("assetBegin", {
        document,
        name: "diagram.png",
        mime: "image/png",
        size: bytes.length,
      })
    ).assetTransfer.id;
    await assert.rejects(fixture.act("assetFinish", { document, id }));
    await fixture.act("assetAppend", {
      document,
      id,
      offset: 0,
      data: bytes.toString("base64"),
    });
    await fixture.act("assetFinish", { document, id });
    state = await fixture.act("assetRead", { document, id, offset: 0 });
    assert.deepEqual(Buffer.from(state.assetTransfer.data, "base64"), bytes);
    const other = (await fixture.act("create")).selected.id;
    await assert.rejects(
      fixture.act("assetRead", { document: other, id, offset: 0 }),
    );
    await assert.rejects(
      fixture.act("assetRead", { document, id: "../outside", offset: 0 }),
    );
    const target = (
      await fixture.act("createLibrary", { area: "shared", name: "共享资料" })
    ).libraryId;
    await fixture.act("selectLibrary", library);
    state = await fixture.act("select", document);
    await fixture.act("copyDocument", {
      id: document,
      version: state.selected.version,
      libraryId: target,
      folderId: "",
    });
    await fixture.act("selectLibrary", target);
    const copy = (await fixture.act("openFolder", "")).documents[0];
    state = await fixture.act("assetRead", {
      document: copy.id,
      id,
      offset: 0,
    });
    assert.deepEqual(Buffer.from(state.assetTransfer.data, "base64"), bytes);
    await fixture.act("delete", { id: copy.id, version: copy.version });
    await assert.rejects(
      access(
        join(
          fixture.root,
          "filesystem/projects",
          createHash("sha256").update(target).digest("hex"),
          "attachments",
          copy.id,
        ),
      ),
    );
    await assert.rejects(
      fixture.act("assetRead", { document: copy.id, id, offset: 0 }),
    );
    const restarted = await pluginFixture({ root: fixture.root });
    await restarted.act("selectLibrary", library);
    state = await restarted.act("assetRead", { document, id, offset: 0 });
    assert.deepEqual(Buffer.from(state.assetTransfer.data, "base64"), bytes);
  } finally {
    await fixture.close();
  }
});
