import { expect, test } from "vitest";
import { LocalEmbeddingsOwner } from "../src/owner";

test.skipIf(!(process.env.YOMNI_LOCAL_EMBED_TEST_DIR ?? process.env.PAL_LOCAL_EMBED_TEST_DIR)).each([
  { model: "BAAI/bge-small-zh-v1.5", dimension: 512 },
  { model: "sentence-transformers/all-MiniLM-L6-v2", dimension: 384 },
])(
  "downloads, runs and restarts local ONNX $model",
  async ({ model, dimension }) => {
    const root = (process.env.YOMNI_LOCAL_EMBED_TEST_DIR ?? process.env.PAL_LOCAL_EMBED_TEST_DIR)!;
    const service = new LocalEmbeddingsOwner(
      root,
      new AbortController().signal,
      () => {},
    );
    try {
      await service.install(model, {
        signal: new AbortController().signal,
        update: () => {},
      });
      expect(
        (await service.list()).find((entry) => entry.id === model)?.installed,
      ).toBe(true);
      const first = await service.embed(
        model,
        ["知识库检索", "中文文档"],
        new AbortController().signal,
      );
      expect(first).toHaveLength(2);
      expect(first[0]).toHaveLength(dimension);
      expect(first[0]!.every(Number.isFinite)).toBe(true);
      await service.setEnabled(model, false);
      await expect(
        service.embed(model, ["中文"], new AbortController().signal),
      ).rejects.toThrow();
      await service.setEnabled(model, true);
    } finally {
      await service.close();
    }
    const reopened = new LocalEmbeddingsOwner(
      root,
      new AbortController().signal,
      () => {},
    );
    try {
      const again = await reopened.embed(
        model,
        ["知识库检索"],
        new AbortController().signal,
      );
      expect(again[0]).toHaveLength(dimension);
    } finally {
      await reopened.close();
    }
  },
  180_000,
);
