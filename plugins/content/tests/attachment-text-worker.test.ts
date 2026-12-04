import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AttachmentTextClient } from "../src/attachment-text-client";
import { makeDocx } from "./attachment-files";

let directory: string, worker: string, probe: string;
beforeAll(async () => {
  directory = await mkdtemp(resolve("artifacts/attachment-text-worker-"));
  worker = join(directory, "attachment-text.worker.cjs");
  probe = join(directory, "probe.worker.cjs");
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const result = await build({
    entryPoints: [resolve("src/attachment-text.worker.ts")],
    outfile: worker,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: Object.keys(manifest.dependencies),
    metafile: true,
  });
  const imports = Object.values(result.metafile.outputs).flatMap((output) =>
    output.imports.map((item) => item.path),
  );
  expect(imports).not.toContain("mammoth");
  expect(imports).toContain("yauzl");
  await build({
    entryPoints: [resolve("tests/fixtures/attachment-text-probe.worker.ts")],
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

test("real worker parses DOCX without transferring ownership of the caller's bytes", async () => {
  const client = new AttachmentTextClient(worker);
  try {
    const word = await makeDocx("Worker Word evidence");
    const before = Buffer.from(word);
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
    expect(word).toEqual(before);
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

test("concurrent workers remain independently cancellable and failures cannot forge source identity", async () => {
  const client = new AttachmentTextClient(probe),
    bytes = Buffer.from("text"),
    controllers = Array.from({ length: 4 }, () => new AbortController());
  try {
    const failures = controllers.map((controller) =>
      expect(
        client.extract(metadata("wait.txt", bytes), bytes, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" }),
    );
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

test("worker uses runtime heap defaults and no inherited environment; invalid sizes and pre-cancelled work do not start", async () => {
  const client = new AttachmentTextClient(probe),
    bytes = Buffer.from("text");
  try {
    await expect(
      client.extract(metadata("limits.txt", bytes), bytes),
    ).rejects.toThrow('"environment":[]');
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
