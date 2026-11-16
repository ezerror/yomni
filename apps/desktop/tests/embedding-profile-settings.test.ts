import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { modelOwnerFixture } from "./fixtures/model-owner";
import type { SaveModelProfileInput } from "@yomni/contracts";

const paths: string[] = [];
const runtimes: (() => Promise<void>)[] = [];
async function repositoryAt(path: string) {
  const f = await modelOwnerFixture(dirname(path));
  runtimes.push(f.close);
  return f.client;
}
afterEach(async () => {
  for (const close of runtimes.splice(0)) await close();
  await Promise.all(
    paths.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "yomni-embedding-profile-"));
  paths.push(dir);
  const path = join(dir, "profiles.json");
  return {
    path,
    repository: await repositoryAt(path),
  };
}
const input: SaveModelProfileInput = {
  purpose: "embedding",
  name: "Vectors",
  protocol: "openai-chat",
  baseUrl: "https://example.test/v1",
  models: ["selected"],
  defaultModel: "selected",
};

describe("manual embedding model persistence", () => {
  it("keeps disabled manual IDs and aliases after save, reopen and duplicate, and removes deleted IDs", async () => {
    const { path, repository } = await fixture();
    const saved = await repository.save({
      ...input,
      availableModels: ["selected", "old-discovery"],
      manualModels: ["selected", "manual-disabled"],
      modelConfigurations: { "manual-disabled": { alias: "Standby vector" } },
    } as SaveModelProfileInput);
    expect(saved.availableModels).toEqual(["selected", "manual-disabled"]);
    const reopened = await repositoryAt(path);
    const loaded = await reopened.resolve(saved.id);
    expect(loaded.manualModels).toEqual(["selected", "manual-disabled"]);
    expect(loaded.models).toEqual(["selected"]);
    expect(loaded.modelConfigurations?.["manual-disabled"]?.alias).toBe(
      "Standby vector",
    );
    const copy = await reopened.duplicate(saved.id, "Copy");
    expect(copy.manualModels).toEqual(loaded.manualModels);
    expect(copy.modelConfigurations).toEqual(loaded.modelConfigurations);
    const updated = await reopened.save({
      ...input,
      id: saved.id,
      models: [],
      manualModels: ["manual-disabled"],
      defaultModel: "",
    });
    expect(updated.availableModels).toEqual(["manual-disabled"]);
    expect(updated.manualModels).toEqual(["manual-disabled"]);
  });

  it("validates manual IDs in the actual model owner", async () => {
    const { repository } = await fixture();
    await expect(
      repository.save({ ...input, manualModels: [" "] }),
    ).rejects.toThrow();
  });
});

describe("chat model candidate refresh", () => {
  it("replaces old discovery while retaining enabled and disabled manual IDs and their configuration", async () => {
    const { repository } = await fixture();
    const saved = await repository.save({
      ...input,
      purpose: "chat",
      availableModels: [
        "selected",
        "old-image",
        "manual-disabled",
        "configured",
      ],
      manualModels: ["manual-disabled"],
      modelConfigurations: {
        configured: { alias: "Disabled chat", supportsImages: true },
        "manual-disabled": { alias: "Private endpoint model" },
      },
    });
    expect(saved.modelConfigurations?.configured?.alias).toBe("Disabled chat");
    const discovered = ["fresh-chat", "embedding-in-name-but-chat-metadata"];
    const availableModels = [...discovered, "selected", "manual-disabled"];
    expect(availableModels).toEqual([
      ...discovered,
      "selected",
      "manual-disabled",
    ]);
    const refreshed = await repository.save({
      ...input,
      purpose: "chat",
      id: saved.id,
      manualModels: saved.manualModels ?? [],
      availableModels,
      modelConfigurations: {
        "manual-disabled": saved.modelConfigurations!["manual-disabled"]!,
      },
    });
    expect(refreshed.availableModels).not.toContain("old-image");
    const reopened = await repository.resolve(saved.id);
    expect(reopened.manualModels).toEqual(["manual-disabled"]);
    expect(reopened.modelConfigurations?.["manual-disabled"]?.alias).toBe(
      "Private endpoint model",
    );
    const removed = await repository.save({
      ...input,
      purpose: "chat",
      id: saved.id,
      manualModels: [],
      availableModels: ["selected"],
    });
    expect(removed.manualModels).toEqual([]);
    expect(removed.availableModels).toEqual(["selected"]);
  });
});
