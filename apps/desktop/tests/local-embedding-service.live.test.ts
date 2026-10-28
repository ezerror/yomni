import { expect, test } from "vitest";
import { LocalEmbeddingService } from "../src/main/services/local-embedding-service";

test.skipIf(!process.env.PAL_LOCAL_EMBED_TEST_DIR)(
  "downloads, runs and restarts a local ONNX model",
  async () => {
    const root = process.env.PAL_LOCAL_EMBED_TEST_DIR!;
    const model = "BAAI/bge-small-zh-v1.5";
    const service = new LocalEmbeddingService(root);
    try {
      await service.install(model);
      expect(
        (await service.list()).find((entry) => entry.id === model)?.installed,
      ).toBe(true);
      const first = await service.embed(
        model,
        ["知识库检索", "中文文档"],
        new AbortController().signal,
      );
      expect(first).toHaveLength(2);
      expect(first[0]).toHaveLength(512);
      expect(first[0]!.every(Number.isFinite)).toBe(true);
      await service.setEnabled(model, false);
      await expect(
        service.embed(model, ["中文"], new AbortController().signal),
      ).rejects.toThrow();
      await service.setEnabled(model, true);
    } finally {
      service.close();
    }
    const reopened = new LocalEmbeddingService(root);
    try {
      const again = await reopened.embed(
        model,
        ["知识库检索"],
        new AbortController().signal,
      );
      expect(again[0]).toHaveLength(512);
    } finally {
      reopened.close();
    }
  },
  180_000,
);
