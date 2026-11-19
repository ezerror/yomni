import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const activate = (...args: unknown[]) => {
  const entry = require.resolve("../dist/index.cjs");
  delete require.cache[entry];
  return require(entry).activate(...args);
};

test("settings SDK JSON payload imports, selects and hides a persisted desktop pet", async (t) => {
  const root = await mkdtemp(path.resolve("tests/.pet-backend-"));
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    await rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, "pet.png");
  const image = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
  image.writeUInt32BE(13, 8);
  image.write("IHDR", 12);
  image.writeUInt32BE(1536, 16);
  image.writeUInt32BE(2288, 20);
  await writeFile(file, image);
  let listener: ((data: unknown) => void) | undefined;
  let closed = 0;
  let received: any;
  const module = await activate({
    storagePath: path.join(root, "store"),
    signal: controller.signal,
    lifetime: { defer: (close: () => Promise<void>) => t.after(close) },
    grantedPermissions: new Set([
      "yomni.desktop.windows",
      "yomni.storage.read",
      "yomni.storage.write",
    ]),
    desktopWindows: {
      open: async () => ({
        onMessage: (next: typeof listener) => {
          listener = next;
          return () => {
            listener = undefined;
          };
        },
        update: async (data: unknown) => {
          received = data;
          listener?.({ type: "ready" });
        },
        close: async () => {
          closed++;
        },
      }),
    },
  } as any);
  const commands = module!.commands!;
  const command = commands.find((c) => c.id === "yomni.pets.show")!;
  assert.equal(command.accountMenu?.locales?.["zh-CN"]?.title, "显示宠物");
  assert.equal(
    command.resolveAccountMenu?.({ projectId: "test" }).locales?.["zh-CN"]
      ?.title,
    "显示宠物",
  );
  assert.ok(module!.settings && "commands" in module!.settings);
  assert.equal("act" in module!.settings!, false);
  const act = (id: string, value?: string) =>
    commands.find((c) => c.id === `yomni.pets.${id}`)!.run!(
      id === "import"
        ? { source: value }
        : value === undefined
          ? {}
          : { id: value },
      {
        context: { signal: controller.signal },
        request: { id: "settings", locale: "zh-CN" },
      } as any,
    ) as Promise<any>;
  const imported = await act("import", file);
  assert.equal(imported.pets.length, 3);
  assert.equal(imported.pets.filter((pet: any) => pet.builtin).length, 2);
  const bird = imported.pets.find((pet: any) => pet.name === "Yomni Bird");
  assert.ok(bird?.builtin);
  assert.equal(bird.version, 3);
  const id = imported.pets.find((pet: any) => !pet.builtin)!.id;
  const preview = await act("preview", id);
  assert.equal(preview.kind, "spritesheet");
  assert.equal(preview.mimeType, "image/png");
  assert.equal(preview.nextOffset, null);
  assert.equal(Buffer.from(preview.chunk, "base64").length, image.length);
  assert.ok(JSON.stringify(preview).length < 100000);
  assert.equal((await act("select", id)).selectedId, id);
  assert.equal(
    command.resolveAccountMenu?.({ projectId: "test" }).locales?.["zh-CN"]
      ?.title,
    "隐藏宠物",
  );
  assert.equal(received.version, 2);
  assert.match(received.spritesheetDataUrl, /^data:image\/png;base64,/);
  await act("hide");
  assert.equal(
    command.resolveAccountMenu?.({ projectId: "test" }).locales?.["zh-CN"]
      ?.title,
    "显示宠物",
  );
  assert.equal(closed, 1);
  assert.equal((await act("snapshot")).enabled, false);
  assert.equal((await act("snapshot")).selectedId, id);
  // A saved enabled flag can outlive its window after a failed restore.
  await writeFile(
    path.join(root, "store", "selection.json"),
    JSON.stringify({ selectedId: id, enabled: true }),
  );
  await command.run!({}, {
    context: { signal: controller.signal },
    request: { id: "account-menu", locale: "zh-CN" },
  } as any);
  assert.equal((await act("snapshot")).enabled, true);
  await command.run!({}, {
    context: { signal: controller.signal },
    request: { id: "account-menu", locale: "zh-CN" },
  } as any);
  assert.equal((await act("snapshot")).enabled, false);
  assert.equal((await act("snapshot")).selectedId, id);
  assert.equal(closed, 2);
  await assert.rejects(act("import", "https://example.com/pet.png"), /权限/);
  await assert.rejects(
    commands.find((c) => c.id === "yomni.pets.select")!.run!({ id: 42 }, {
      context: { signal: controller.signal },
      request: { id: "settings", locale: "zh-CN" },
    } as any),
    /文字参数/,
  );
  await act("remove", id);
  assert.equal((await act("snapshot")).pets.length, 2);
  await assert.rejects(
    act("remove", imported.pets.find((pet: any) => pet.builtin)!.id),
    /内置/,
  );
  await act("select", bird.id);
  assert.deepEqual(Object.keys(received.animationSet).sort(), [
    "failed",
    "idle",
    "jumping",
    "lookLeft",
    "lookRight",
    "review",
    "running",
    "runningLeft",
    "runningRight",
    "waiting",
    "waving",
  ]);
  for (const entry of Object.values(received.animationSet) as any[]) {
    assert.match(entry.animatedSrc, /^data:image\/webp;base64,/);
    assert.match(entry.stillSrc, /^data:image\/webp;base64,/);
  }
  assert.equal(received.lookFrameSet.length, 16);
  assert.equal(received.lookStillFrameSet.length, 16);
  assert.equal(received.lookReturnFrameSet.length, 16);
  assert.equal(received.tracking.idleReturnMs, 1800);
  await act("hide");
  // Drain deferred restoration before removing this isolated store.
  await new Promise((resolve) => setTimeout(resolve, 5));
});
