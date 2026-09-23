import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelProfileRepository } from "../apps/desktop/src/main/infrastructure/model-profile-repository";
import { ModelProfileService } from "../apps/desktop/src/main/services/model-profile-service";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ModelProfileService model discovery", () => {
  it("discovers models from an unsaved form without persisting its secret", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: "chat-new" }, { id: "text-embedding-3-small" }],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const repository = {
      list: vi.fn(),
      save: vi.fn(),
      resolve: vi.fn(),
    };
    const service = new ModelProfileService(
      repository as unknown as ModelProfileRepository,
    );

    const result = await service.discover({
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1",
      apiKey: "temporary-secret",
      seedModels: ["chat-seed"],
    });

    expect(result).toEqual(["chat-seed", "chat-new"]);
    expect(repository.save).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer temporary-secret" },
      }),
    );
  });

  it("reuses a stored secret only inside the main process", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const repository = {
      list: vi.fn(),
      save: vi.fn(),
      resolve: vi.fn().mockResolvedValue({
        apiKey: "stored-secret",
        baseUrl: "https://api.anthropic.com",
      }),
    };
    const service = new ModelProfileService(
      repository as unknown as ModelProfileRepository,
    );

    await service.discover({
      profileId: "123e4567-e89b-12d3-a456-426614174000",
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      apiKey: "",
      seedModels: [],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models",
      expect.objectContaining({
        headers: {
          "x-api-key": "stored-secret",
          "anthropic-version": "2023-06-01",
        },
      }),
    );
  });
});
