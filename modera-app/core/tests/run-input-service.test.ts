import { describe, expect, it, vi } from "vitest";
import type { StartRunInput } from "@modera/contracts";
import { RunInputService } from "../apps/desktop/src/main/services/run-input-service";

const input = {
  projectId: "default",
  sessionId: "session",
  content: "inspect",
  selection: { profileId: "profile", model: "model", reasoningEffort: "none" },
} as StartRunInput;

function harness(mimeType: string, options?: { vision?: boolean; cli?: boolean; cliImages?: boolean }) {
  const file = { id: "attachment", mimeType };
  const profile = {
    id: "profile",
    enabled: true,
    models: ["model"],
    ...(options?.cli ? {
      connection: { kind: "agent" },
      modelConfigurations: { model: { cliImages: options.cliImages, cliFiles: false } },
    } : {}),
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
    expect((await service.prepare({ ...input, attachmentIds: [file.id] })).attachments).toEqual([file]);
    expect(await service.prepareQueued("profile", "model", [file.id])).toEqual([file]);
    expect(models.supportsImages).toHaveBeenCalledTimes(2);
  });

  it("rejects unsupported images on both paths", async () => {
    const { service } = harness("image/gif");
    await expect(service.prepare({ ...input, attachmentIds: ["attachment"] })).rejects.toThrow("PNG/JPEG");
    await expect(service.prepareQueued("profile", "model", ["attachment"])).rejects.toThrow("PNG/JPEG");
  });

  it("rejects images when the selected API model has no vision capability", async () => {
    const { service } = harness("image/jpeg", { vision: false });
    await expect(service.prepare({ ...input, attachmentIds: ["attachment"] })).rejects.toThrow("视觉输入");
    await expect(service.prepareQueued("profile", "model", ["attachment"])).rejects.toThrow("视觉输入");
  });

  it("uses CLI attachment capabilities instead of API vision capability", async () => {
    const { service, models } = harness("image/png", { cli: true, cliImages: false });
    await expect(service.prepare({ ...input, attachmentIds: ["attachment"] })).rejects.toThrow("CLI 不支持");
    await expect(service.prepareQueued("profile", "model", ["attachment"])).rejects.toThrow("CLI 不支持");
    expect(models.supportsImages).not.toHaveBeenCalled();
  });

  it("does not resolve a profile for a queued text-only input", async () => {
    const { service, models, attachments } = harness("text/plain");
    expect(await service.prepareQueued("profile", "model")).toEqual([]);
    expect(models.resolve).not.toHaveBeenCalled();
    expect(attachments.resolve).not.toHaveBeenCalled();
  });
});
