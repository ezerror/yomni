import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelProfileRepository } from "../src/main/infrastructure/model-profile-repository";
import { saveModelProfileSchema } from "../src/main/ipc/model-schemas";
import type { SaveModelProfileInput } from "@anypal/contracts";
import { isModelTaskCancelled } from "../src/renderer/src/features/settings/models/model-operation-errors";
import { refreshedModelCandidates } from "../src/renderer/src/features/settings/models/model-candidates";

const paths: string[] = [];
afterEach(async () => {
  await Promise.all(
    paths.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "pal-embedding-profile-"));
  paths.push(dir);
  const path = join(dir, "models.json");
  return {
    path,
    repository: new ModelProfileRepository(path, {
      encrypt: (value) => value,
      decrypt: (value) => value,
    }),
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
  it("removes legacy unselected discovery candidates without changing chat discovery lists", async () => {
    const { path, repository } = await fixture();
    const legacy = {
      ...input,
      id: "legacy",
      encryptedApiKey: "",
      enabled: true,
      updatedAt: "",
      availableModels: ["selected", "gpt-realtime", "whisper", "dall-e"],
      modelConfigurations: { selected: { alias: "Selected vector" } },
    };
    await writeFile(
      path,
      JSON.stringify([legacy, { ...legacy, id: "chat", purpose: "chat" }]),
    );
    const profiles = await repository.list();
    expect(profiles[0]?.availableModels).toEqual(["selected"]);
    expect(profiles[0]?.manualModels).toEqual(["selected"]);
    expect(profiles[1]?.availableModels).toEqual(legacy.availableModels);
    const copy = await repository.duplicate("legacy", "Copy");
    expect(copy.availableModels).toEqual(["selected"]);
    const stored = JSON.parse(await readFile(path, "utf8"));
    expect(
      stored.find((profile: { id: string }) => profile.id === "legacy")
        .availableModels,
    ).toEqual(["selected"]);
    const disabled = await repository.save({
      ...input,
      id: "legacy",
      models: [],
      manualModels: ["selected"],
      defaultModel: "",
      modelConfigurations: legacy.modelConfigurations,
    });
    expect(disabled.availableModels).toEqual(["selected"]);
    expect(disabled.modelConfigurations?.selected?.alias).toBe(
      "Selected vector",
    );
  });

  it("keeps disabled manual IDs and aliases after save, reopen and duplicate, and removes deleted IDs", async () => {
    const { path, repository } = await fixture();
    const saved = await repository.save(
      saveModelProfileSchema.parse({
        ...input,
        availableModels: ["selected", "old-discovery"],
        manualModels: ["selected", "manual-disabled"],
        modelConfigurations: { "manual-disabled": { alias: "Standby vector" } },
      }) as SaveModelProfileInput,
    );
    expect(saved.availableModels).toEqual(["selected", "manual-disabled"]);
    const reopened = new ModelProfileRepository(path, {
      encrypt: (value) => value,
      decrypt: (value) => value,
    });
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

  it("validates manual IDs at the IPC boundary", () => {
    expect(
      saveModelProfileSchema.safeParse({ ...input, manualModels: [" "] })
        .success,
    ).toBe(false);
    expect(
      saveModelProfileSchema.safeParse({
        ...input,
        manualModels: ["x".repeat(201)],
      }).success,
    ).toBe(false);
  });
});

describe("local model installation cancellation", () => {
  it("recognizes task cancellation across Electron errors without hiding ordinary failures", () => {
    expect(isModelTaskCancelled({ code: "TASK_CANCELLED" })).toBe(true);
    expect(
      isModelTaskCancelled(
        new Error(
          "Error invoking remote method 'models:install-local-embedding': Error: TASK_CANCELLED",
        ),
      ),
    ).toBe(true);
    expect(isModelTaskCancelled("TASK_CANCELLED")).toBe(true);
    expect(isModelTaskCancelled(new Error("TASK_FAILED"))).toBe(false);
    expect(isModelTaskCancelled(new Error("Could not download model"))).toBe(
      false,
    );
    expect(isModelTaskCancelled(null)).toBe(false);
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
    const availableModels = refreshedModelCandidates(
      discovered,
      saved.models,
      saved.manualModels ?? [],
    );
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
