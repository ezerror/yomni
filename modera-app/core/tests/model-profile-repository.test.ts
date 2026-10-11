import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { ModelProfileRepository } from "../apps/desktop/src/main/infrastructure/model-profile-repository";

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryPaths
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("ModelProfileRepository", () => {
  it("copies encrypted credentials, persists enabled state and rejects edits after deletion", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-models-"));
    temporaryPaths.push(root);
    const path = join(root, "models.json");
    const codec = {
      encrypt: (value: string) => Buffer.from(value).toString("base64"),
      decrypt: (value: string) => Buffer.from(value, "base64").toString(),
    };
    const repository = new ModelProfileRepository(path, codec);
    const original = await repository.save({
      name: "original",
      contextInputBudget: 96000,
      modelBudgets: {
        model: {
          contextInputBudget: 32000,
          maxOutputTokens: 2048,
          contextWindowTokens: 64000,
        },
      },
      promptCaching: true,
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1",
      apiKey: "private-key",
      defaultModel: "model",
      models: ["second-model"],
    });
    const copy = await repository.duplicate(original.id, "copy");
    expect(copy.enabled).toBe(false);
    expect(copy.id).not.toBe(original.id);
    expect(copy.models).toEqual(original.models);
    expect(copy.contextInputBudget).toBe(96000);
    expect(copy.modelBudgets).toEqual(original.modelBudgets);
    expect(copy.promptCaching).toBe(true);
    expect((await repository.resolve(copy.id)).apiKey).toBe("private-key");
    await repository.setEnabled(copy.id, true);
    const reopened = new ModelProfileRepository(path, codec);
    expect((await reopened.resolve(copy.id)).enabled).toBe(true);
    expect((await reopened.resolve(copy.id)).contextInputBudget).toBe(96000);
    expect((await reopened.resolve(copy.id)).modelBudgets).toEqual(
      original.modelBudgets,
    );
    await expect(
      reopened.save({
        ...copy,
        modelBudgets: { model: { maxOutputTokens: -1 } },
      }),
    ).rejects.toThrow("Invalid model runtime budget");
    const cleared = await reopened.save({ ...copy, modelBudgets: {} });
    expect(cleared.modelBudgets).toEqual({});
    await reopened.delete(original.id);
    expect(await reopened.list()).toHaveLength(1);
    await expect(reopened.save({ ...original, apiKey: "" })).rejects.toThrow(
      "不存在",
    );
    expect(await readFile(path, "utf8")).not.toContain("private-key");
    expect((await reopened.resolve(copy.id)).apiKey).toBe("private-key");
  });

  it("serializes concurrent writes and treats legacy profiles as enabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-models-"));
    temporaryPaths.push(root);
    const path = join(root, "models.json");
    const repository = new ModelProfileRepository(path, {
      encrypt: (value) => value,
      decrypt: (value) => value,
    });
    const input = {
      name: "one",
      protocol: "openai-chat" as const,
      baseUrl: "https://example.test",
      defaultModel: "m",
      models: [],
    };
    const [first] = await Promise.all([
      repository.save(input),
      repository.save({ ...input, name: "two" }),
    ]);
    expect(await repository.list()).toHaveLength(2);
    const records = JSON.parse(await readFile(path, "utf8")) as Array<
      Record<string, unknown>
    >;
    for (const record of records) delete record.enabled;
    await writeFile(path, JSON.stringify(records));
    expect((await repository.resolve(first.id)).enabled).toBe(true);
  });
  it("never exposes or stores a plaintext API key", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-models-"));
    temporaryPaths.push(root);
    const path = join(root, "models.json");
    const repository = new ModelProfileRepository(path, {
      encrypt: (value) => Buffer.from(`encoded:${value}`).toString("base64"),
      decrypt: (value) => Buffer.from(value, "base64").toString().slice(8),
    });
    const saved = await repository.save({
      name: "测试服务",
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1/",
      apiKey: "top-secret",
      defaultModel: "model-a",
      models: ["model-b"],
    });

    expect(saved).not.toHaveProperty("apiKey");
    expect(saved.baseUrl).toBe("https://example.test/v1");
    expect(saved.models).toEqual(["model-b"]);
    expect(saved.defaultModel).toBe("model-b");
    expect(await readFile(path, "utf8")).not.toContain("top-secret");
    expect((await repository.resolve(saved.id)).apiKey).toBe("top-secret");
  });

  it("preserves the encrypted key when an edit leaves apiKey empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-models-"));
    temporaryPaths.push(root);
    const repository = new ModelProfileRepository(join(root, "models.json"), {
      encrypt: (value) => `encrypted:${value}`,
      decrypt: (value) => value.slice(10),
    });
    const saved = await repository.save({
      name: "服务",
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1",
      apiKey: "secret",
      defaultModel: "a",
      models: [],
    });
    await repository.save({
      id: saved.id,
      name: "新名称",
      protocol: "openai-chat",
      baseUrl: saved.baseUrl,
      apiKey: "",
      defaultModel: "b",
      models: [],
    });
    expect((await repository.resolve(saved.id)).apiKey).toBe("secret");
  });
});
