import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import JSZip from "jszip";
import type { AttachmentExtraction } from "@modera/contracts";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";
import { PluginHistoryService } from "../apps/desktop/src/main/services/plugin-history-service";
import { makeDocx, makePdf } from "./attachment-files";

const scope = { owner: "example.materials", projectId: "project" };
const context = {
  projectId: scope.projectId,
  sessionId: "current",
  runId: "run",
  signal: new AbortController().signal,
};
const formats = [
  {
    extension: "pdf",
    format: "pdf",
    bytes: async (text: string) => makePdf(text),
  },
  {
    extension: "docx",
    format: "docx",
    bytes: async (text: string) => {
      const zip = await JSZip.loadAsync(await makeDocx(text));
      return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
    },
  },
] as const;

test.each(formats)(
  "real $extension material history retains full evidence, raw revisions and scoped ownership across restart",
  async (file) => {
    const root = await mkdtemp(
      join(tmpdir(), "modera-history-material-files-"),
    );
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const attachments = new AttachmentService(root);
    const [material] = await attachments.uploadMaterials(scope, [
      {
        name: `Evidence.${file.extension}`,
        bytes: await file.bytes("Original material evidence"),
      },
    ]);
    const restored = new AttachmentService(root);
    const history = new PluginHistoryService(
      { list: async () => [], get: async () => null },
      undefined,
      restored,
    );
    const command = { action: "material" as const, attachmentId: material!.id };
    const original = (await history.executeOwned(
      scope.owner,
      command,
      context,
    )) as AttachmentExtraction;
    expect(original).toMatchObject({
      format: file.format,
      truncated: false,
      attachment: { id: material!.id, name: material!.name },
    });
    expect(original.text).toContain("Original material evidence");
    expect(original.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(original.attachment).not.toHaveProperty("path");
    expect(
      await history.executeOwned(
        scope.owner,
        { ...command, mode: "metadata" },
        context,
      ),
    ).toEqual(material);
    await expect(
      history.executeOwned("other", command, context),
    ).rejects.toThrow("scope");
    await expect(
      history.executeOwned(scope.owner, command, {
        ...context,
        projectId: "other",
      }),
    ).rejects.toThrow("scope");
    await expect(history.execute(command, context)).rejects.toThrow(
      "host-bound",
    );

    // Keep the byte length fixed so this exercises content revision/cache validation, not size rejection.
    const changed = await file.bytes("Revisedx material evidence");
    expect(changed.length).toBe(material!.size);
    await writeFile(join(root, material!.id, "data"), changed);
    const current = (await history.executeOwned(
      scope.owner,
      command,
      context,
    )) as AttachmentExtraction;
    expect(current.text).toContain("Revisedx material evidence");
    expect(current.text).not.toContain("Original material evidence");
    expect(current.revision).not.toBe(original.revision);
  },
);

test("image material metadata is available but text history explicitly refuses visual evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-history-material-image-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const attachments = new AttachmentService(root);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX9sAAAAASUVORK5CYII=",
    "base64",
  );
  const [material] = await attachments.uploadMaterials(scope, [
    { name: "Evidence.png", bytes: png },
  ]);
  const history = new PluginHistoryService(
    { list: async () => [], get: async () => null },
    undefined,
    attachments,
  );
  const command = { action: "material" as const, attachmentId: material!.id };
  expect(
    await history.executeOwned(
      scope.owner,
      { ...command, mode: "metadata" },
      context,
    ),
  ).toMatchObject({ mimeType: "image/png" });
  await expect(
    history.executeOwned(scope.owner, command, context),
  ).rejects.toThrow("visual recognition");
});
