import { afterEach, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { contentStorage, storageGate } from "../src/storage";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
it("measures owned media without following links and clears only the selected store", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-media-"));
  roots.push(root);
  for (const name of ["resources", "attachments", "originals"]) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, "file"), "keep");
  }
  await symlink(
    join(root, "originals"),
    join(root, "resources/linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const service = contentStorage(root, () => {}),
    context = { signal: new AbortController().signal } as never;
  const areas = (await service.methods.list!.call({}, context)) as {
    id: string;
    bytes: number;
  }[];
  expect(areas.find((area) => area.id === "images")?.bytes).toBe(4);
  await service.methods.clear!.call({ id: "images" }, context);
  expect(await readFile(join(root, "attachments/file"), "utf8")).toBe("keep");
  expect(await readFile(join(root, "originals/file"), "utf8")).toBe("keep");
  await expect(
    service.methods.clear!.call({ id: "../originals" }, context),
  ).rejects.toThrow();
});
it("refuses destructive maintenance while a resource save is active", async () => {
  let release!: () => void;
  const services = storageGate()({
    save: {
      contract: "example.resources",
      apiVersion: 1,
      methods: {
        save: {
          call: () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        },
      },
    },
    storage: {
      contract: "yomni.storage.provider",
      apiVersion: 1,
      methods: { clear: { call: async () => "cleared" } },
    },
  });
  const context = { signal: new AbortController().signal } as never;
  const pending = services.save!.methods.save!.call({}, context);
  await expect(
    services.storage!.methods.clear!.call({}, context),
  ).rejects.toThrow("busy");
  release();
  await pending;
  expect(await services.storage!.methods.clear!.call({}, context)).toBe(
    "cleared",
  );
});
