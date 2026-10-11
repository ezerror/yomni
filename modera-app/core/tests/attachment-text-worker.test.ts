import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AttachmentTextClient } from "../apps/desktop/src/main/extensions/attachment-text-client";
import { makeDocx, makePdf } from "./attachment-files";

let directory: string, worker: string, probe: string;
beforeAll(async () => {
  directory = await mkdtemp(resolve("artifacts/attachment-text-worker-"));
  worker = join(directory, "attachment-text.worker.cjs");
  probe = join(directory, "probe.worker.cjs");
  await build({
    entryPoints: [
      resolve(
        "core/apps/desktop/src/main/extensions/attachment-text.worker.ts",
      ),
    ],
    outfile: worker,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
  });
  await build({
    entryPoints: [
      resolve("core/tests/fixtures/attachment-text-probe.worker.ts"),
    ],
    outfile: probe,
    bundle: true,
    platform: "node",
    format: "cjs",
  });
});
afterAll(async () => {
  if (directory) {
    expect(resolve(directory).startsWith(resolve("artifacts") + sep)).toBe(
      true,
    );
    await rm(directory, { recursive: true, force: true });
  }
});
const metadata = (name: string, bytes: Buffer, mimeType = "text/plain") => ({
  id: "source",
  name,
  size: bytes.length,
  mimeType,
});

test("real worker parses PDF and DOCX without transferring ownership of the caller's bytes", async () => {
  const client = new AttachmentTextClient(worker);
  try {
    const bytes = makePdf("Worker PDF evidence"),
      before = Buffer.from(bytes);
    const result = await client.extract(
      metadata("Evidence.pdf", bytes, "application/pdf"),
      bytes,
    );
    expect(result).toMatchObject({
      format: "pdf",
      pages: 1,
      text: "[Page 1]\nWorker PDF evidence",
    });
    expect(bytes).toEqual(before);
    const word = await makeDocx("Worker Word evidence");
    expect(
      await client.extract(
        metadata(
          "Evidence.docx",
          word,
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ),
        word,
      ),
    ).toMatchObject({ format: "docx", text: "Worker Word evidence\n\n" });
  } finally {
    await client.close();
  }
});

test("cancellation, timeout and close terminate waiting workers without returning invented content", async () => {
  const bytes = Buffer.from("text"),
    input = metadata("wait.txt", bytes);
  const controller = new AbortController(),
    client = new AttachmentTextClient(probe);
  const pending = client.extract(input, bytes, controller.signal);
  const cancellation = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  controller.abort();
  await cancellation;
  await client.close();
  await expect(client.extract(input, bytes)).rejects.toThrow("closed");
  const timed = new AttachmentTextClient(probe, 100);
  try {
    await expect(timed.extract(input, bytes)).rejects.toThrow("timed out");
  } finally {
    await timed.close();
  }
  const closing = new AttachmentTextClient(probe);
  const stopped = expect(closing.extract(input, bytes)).rejects.toThrow(
    "closed",
  );
  await closing.close();
  await stopped;
});

test("worker admission is bounded and failures cannot forge source identity", async () => {
  const client = new AttachmentTextClient(probe),
    bytes = Buffer.from("text"),
    controllers = [new AbortController(), new AbortController()];
  try {
    const failures = controllers.map((controller) =>
      expect(
        client.extract(metadata("wait.txt", bytes), bytes, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" }),
    );
    await expect(
      client.extract(metadata("wait.txt", bytes), bytes),
    ).rejects.toThrow("capacity reached");
    controllers.forEach((controller) => controller.abort());
    await Promise.all(failures);
  } finally {
    await client.close();
  }
  const forged = new AttachmentTextClient(probe);
  try {
    await expect(
      forged.extract(metadata("mismatch.txt", bytes), bytes),
    ).rejects.toThrow("source mismatch");
  } finally {
    await forged.close();
  }
  const exited = new AttachmentTextClient(probe);
  try {
    await expect(
      exited.extract(metadata("exit.txt", bytes), bytes),
    ).rejects.toThrow("without a result");
  } finally {
    await exited.close();
  }
});

test("worker gets bounded JS heap and no inherited environment; invalid sizes and pre-cancelled work do not start", async () => {
  const client = new AttachmentTextClient(probe),
    bytes = Buffer.from("text");
  try {
    await expect(
      client.extract(metadata("limits.txt", bytes), bytes),
    ).rejects.toThrow('"maxOldGenerationSizeMb":256');
  } finally {
    await client.close();
  }
  const fresh = new AttachmentTextClient(probe);
  try {
    await expect(
      fresh.extract(metadata("limits.txt", bytes), bytes),
    ).rejects.toThrow('"environment":[]');
    await expect(
      fresh.extract({ ...metadata("wait.txt", bytes), size: 0 }, bytes),
    ).rejects.toThrow("size mismatch");
    const controller = new AbortController();
    controller.abort();
    await expect(
      fresh.extract(metadata("wait.txt", bytes), bytes, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    await fresh.close();
  }
});
