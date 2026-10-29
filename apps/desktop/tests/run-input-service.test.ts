import { describe, expect, it, vi } from "vitest";
import type { StartRunInput } from "@anypal/contracts";
import { RunInputService } from "../src/main/services/run-input-service";

const input = {
  projectId: "default",
  sessionId: "session",
  content: "inspect",
  selection: { profileId: "profile", model: "model", reasoningEffort: "none" },
} as StartRunInput;

function harness(
  mimeType: string,
  options?: { vision?: boolean; cli?: boolean; cliImages?: boolean },
) {
  const file = { id: "attachment", mimeType };
  const profile = {
    id: "profile",
    enabled: true,
    models: ["model"],
    ...(options?.cli
      ? {
          connection: { kind: "agent" },
          modelConfigurations: {
            model: { cliImages: options.cliImages, cliFiles: false },
          },
        }
      : {}),
  };
  const models = {
    resolve: vi.fn(async () => profile),
    supportsImages: vi.fn(async () => options?.vision ?? true),
  };
  const attachments = { resolve: vi.fn(async () => [file]) };
  const service = new RunInputService(models as never, attachments as never);
  return { service, models, attachments, file, profile };
}

describe("RunInputService", () => {
  it("resolves the same image for a new run and a queued input", async () => {
    const { service, file, models } = harness("image/png");
    expect(
      (await service.prepare({ ...input, attachmentIds: [file.id] }))
        .attachments,
    ).toEqual([file]);
    expect(await service.prepareQueued("profile", "model", [file.id])).toEqual([
      file,
    ]);
    expect(models.supportsImages).toHaveBeenCalledTimes(2);
  });

  it("rejects unsupported images on both paths", async () => {
    const { service } = harness("image/gif");
    await expect(
      service.prepare({ ...input, attachmentIds: ["attachment"] }),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_ATTACHMENT",
      retryable: false,
    });
    await expect(
      service.prepareQueued("profile", "model", ["attachment"]),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_ATTACHMENT",
      retryable: false,
    });
  });

  it("rejects images when the selected API model has no vision capability", async () => {
    const { service } = harness("image/jpeg", { vision: false });
    await expect(
      service.prepare({ ...input, attachmentIds: ["attachment"] }),
    ).rejects.toMatchObject({ code: "VISION_UNAVAILABLE", retryable: false });
    await expect(
      service.prepareQueued("profile", "model", ["attachment"]),
    ).rejects.toMatchObject({ code: "VISION_UNAVAILABLE", retryable: false });
  });

  it("uses CLI attachment capabilities instead of API vision capability", async () => {
    const { service, models } = harness("image/png", {
      cli: true,
      cliImages: false,
    });
    await expect(
      service.prepare({ ...input, attachmentIds: ["attachment"] }),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_ATTACHMENT",
      retryable: false,
    });
    await expect(
      service.prepareQueued("profile", "model", ["attachment"]),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_ATTACHMENT",
      retryable: false,
    });
    expect(models.supportsImages).not.toHaveBeenCalled();
  });

  it("does not resolve a profile for a queued text-only input", async () => {
    const { service, models, attachments } = harness("text/plain");
    expect(await service.prepareQueued("profile", "model")).toEqual([]);
    expect(models.resolve).not.toHaveBeenCalled();
    expect(attachments.resolve).not.toHaveBeenCalled();
  });

  it("classifies a disabled model without changing its user-facing message", async () => {
    const { service, profile } = harness("text/plain");
    profile.models.splice(0);
    await expect(service.prepare(input)).rejects.toMatchObject({
      code: "MODEL_UNAVAILABLE",
      retryable: false,
      message: "所选模型未启用",
    });
  });

  it("rejects a disabled reasoning level before selecting an account transport", async () => {
    const { service, profile } = harness("text/plain");
    Object.assign(profile, {
      connection: { kind: "account", accountId: "vendor-1" },
      modelConfigurations: { model: { reasoningEfforts: ["low"] } },
    });
    await expect(service.prepare(input)).rejects.toMatchObject({
      code: "MODEL_UNAVAILABLE",
      source: "run-input",
      retryable: false,
      message: "所选推理级别未对该模型启用",
    });
  });

  it("accepts exact native CLI IDs without requiring API reasoning grades or rewriting default", async () => {
    const { service, profile } = harness("text/plain", { cli: true });
    Object.assign(profile, {
      modelConfigurations: {
        model: {
          reasoningEfforts: [],
          cliReasoningOptions: [
            { id: "vendor:custom-depth", label: "Custom depth" },
            { id: "default", label: "Native default" },
            { id: "max", label: "Maximum" },
          ],
        },
      },
    });
    for (const cliReasoning of ["vendor:custom-depth", "default", "max"]) {
      const value: StartRunInput = {
        ...input,
        selection: { ...input.selection, cliReasoning },
      };
      expect((await service.prepare(value)).profile).toBe(profile);
      expect(value.selection.cliReasoning).toBe(cliReasoning);
    }
    for (const cliReasoning of ["unknown", "vendor:custom-depth "]) {
      await expect(
        service.prepare({
          ...input,
          selection: { ...input.selection, cliReasoning },
        }),
      ).rejects.toMatchObject({
        code: "MODEL_UNAVAILABLE",
        source: "run-input",
        retryable: false,
      });
    }
  });

  it("allows follow CLI when native reasoning metadata is empty or missing", async () => {
    const { service, profile } = harness("text/plain", { cli: true });
    for (const modelConfigurations of [
      { model: { reasoningEfforts: [], cliReasoningOptions: [] } },
      { model: { reasoningEfforts: [] } },
      {},
    ]) {
      Object.assign(profile, { modelConfigurations });
      for (const cliReasoning of [undefined, ""]) {
        expect(
          (
            await service.prepare({
              ...input,
              selection: { ...input.selection, cliReasoning },
            })
          ).profile,
        ).toBe(profile);
      }
      await expect(
        service.prepare({
          ...input,
          selection: { ...input.selection, cliReasoning: "default" },
        }),
      ).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    }
  });

  it("keeps API reasoning validation independent of CLI-native metadata", async () => {
    const { service, profile } = harness("text/plain");
    Object.assign(profile, {
      modelConfigurations: {
        model: {
          reasoningEfforts: ["high"],
          cliReasoningOptions: [{ id: "custom", label: "Custom" }],
        },
      },
    });
    expect(
      (
        await service.prepare({
          ...input,
          selection: {
            ...input.selection,
            reasoningEffort: "high",
            cliReasoning: "unrelated",
          },
        })
      ).profile,
    ).toBe(profile);
    await expect(
      service.prepare({
        ...input,
        selection: {
          ...input.selection,
          reasoningEffort: "low",
          cliReasoning: "custom",
        },
      }),
    ).rejects.toMatchObject({
      code: "MODEL_UNAVAILABLE",
      source: "run-input",
      retryable: false,
      message: "所选推理级别未对该模型启用",
    });
  });

  it("classifies unavailable attachment storage as retryable", async () => {
    const { models } = harness("text/plain");
    const service = new RunInputService(models as never, undefined);
    await expect(
      service.prepare({ ...input, attachmentIds: ["attachment"] }),
    ).rejects.toMatchObject({
      code: "ATTACHMENT_UNAVAILABLE",
      retryable: true,
    });
  });
});
