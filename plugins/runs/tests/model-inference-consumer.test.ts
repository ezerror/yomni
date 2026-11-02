import { describe, expect, it, vi } from "vitest";
import type { ModelRequest, StartRunInput } from "@anypal/contracts";
import type { ServiceHandle } from "@anypal/contracts/plugin";
import type {
  ModelProfile,
  ResolvedModelSelection,
} from "@anypal/contracts/model-profiles";
import { MODEL_INFERENCE_CONTRACT } from "@anypal/contracts/model-inference";
import { ModelProfileService } from "../src/model-profile-service";

const profile: ModelProfile = {
  id: "profile",
  name: "Model",
  enabled: true,
  protocol: "openai-chat",
  baseUrl: "https://example.invalid",
  defaultModel: "model",
  models: ["model"],
  hasApiKey: true,
  updatedAt: new Date(0).toISOString(),
};
const input = {
  sessionId: "session",
  projectId: "project",
  content: "question",
  selection: { profileId: profile.id, model: "model", reasoningEffort: "low" },
} as StartRunInput;
const request = {
  sessionId: input.sessionId,
  runId: "run",
  messages: [],
  tools: [],
  signal: new AbortController().signal,
} as unknown as ModelRequest;
function fixture(kind: "api" | "account" | "cli" = "api") {
  const selected: ResolvedModelSelection = {
    profile,
    selection: input.selection,
    provider: {
      owner: "example.provider",
      id: "models",
      kind,
      service: {
        id: "example.provider.inference",
        ...MODEL_INFERENCE_CONTRACT,
      },
    },
  };
  const call = vi.fn(async () => selected);
  const stream = vi.fn(async function* (_method: string, _input: unknown) {
    yield { type: "completed" };
  });
  const handle: ServiceHandle = {
    apiVersion: 1,
    call,
    stream,
    subscribe: async function* () {},
  };
  const selectService = vi.fn(async () => handle);
  const client = new ModelProfileService({
    profiles: handle,
    selection: handle,
    select: selectService,
  });
  return { selected, call, stream, selectService, client };
}
async function consume(client: ModelProfileService, signal = request.signal) {
  const events = [];
  for await (const event of client
    .createAdapter(profile, input)
    .stream({ ...request, signal }))
    events.push(event);
  return events;
}
describe("run-owned inference consumer", () => {
  it.each(["api", "account"] as const)(
    "lazily selects the authoritative %s service with public metadata only",
    async (kind) => {
      const f = fixture(kind);
      const adapter = f.client.createAdapter(profile, input);
      expect(f.call).not.toHaveBeenCalled();
      expect(f.selectService).not.toHaveBeenCalled();
      const events = [];
      for await (const event of adapter.stream(request)) events.push(event);
      expect(events).toEqual([{ type: "completed" }]);
      expect(f.call).toHaveBeenCalledWith("resolve", input.selection, {
        signal: request.signal,
        sessionId: request.sessionId,
      });
      expect(f.selectService).toHaveBeenCalledWith(
        "modelInference",
        { provider: "example.provider", service: "example.provider.inference" },
        { signal: request.signal, sessionId: request.sessionId },
      );
      expect(f.stream.mock.calls[0]?.[1]).not.toHaveProperty("apiKey");
    },
  );
  it("propagates an unavailable account provider without selecting an API fallback", async () => {
    const f = fixture("account");
    f.call.mockRejectedValue(new Error("Model provider unavailable"));
    await expect(consume(f.client)).rejects.toThrow(
      "Model provider unavailable",
    );
    expect(f.selectService).not.toHaveBeenCalled();
    expect(f.stream).not.toHaveBeenCalled();
  });
  it.each([
    { kind: "cli" },
    { service: { id: "another.owner.inference", ...MODEL_INFERENCE_CONTRACT } },
    {
      service: {
        id: "example.provider.inference",
        contract: "other.contract",
        apiVersion: 1,
      },
    },
    {
      service: {
        id: "example.provider.inference",
        ...MODEL_INFERENCE_CONTRACT,
        transport: "reference",
      },
    },
  ])(
    "rejects incompatible provider references before selection: %j",
    async (override) => {
      const f = fixture();
      Object.assign(f.selected.provider, override);
      await expect(consume(f.client)).rejects.toThrow(
        "does not offer model inference",
      );
      expect(f.selectService).not.toHaveBeenCalled();
    },
  );
  it.each(["selection", "binding"])(
    "does not start a stream after cancellation during %s",
    async (stage) => {
      const f = fixture("account");
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (stage === "selection")
        f.call.mockImplementation(async () => {
          await ready;
          return f.selected;
        });
      else
        f.selectService.mockImplementation(async () => {
          await ready;
          return {
            apiVersion: 1,
            call: f.call,
            stream: f.stream,
            subscribe: async function* () {},
          };
        });
      const controller = new AbortController();
      const reading = consume(f.client, controller.signal);
      await vi.waitFor(() =>
        expect(
          stage === "selection" ? f.call : f.selectService,
        ).toHaveBeenCalledOnce(),
      );
      controller.abort();
      release();
      await expect(reading).rejects.toMatchObject({ name: "AbortError" });
      expect(f.stream).not.toHaveBeenCalled();
    },
  );
});
