import { createHash } from "node:crypto";
import { modelInferenceAdapter } from "@yomni/plugin-sdk/model-inference";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { modelOwnerFixture } from "./fixtures/model-owner";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllGlobals();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-product-models-"));
  const value = await modelOwnerFixture(root);
  cleanup.push(async () => {
    await value.close();
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  });
  return { ...value, root };
}

describe("desktop model service consumer", () => {
  it("discovers an unsaved form through the declared provider without persisting its secret", async () => {
    const f = await fixture();
    const fetcher = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            data: [{ id: "chat-new" }, { id: "text-embedding-3-small" }],
          }),
        ),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(
      await f.client.discover({
        protocol: "openai-chat",
        baseUrl: "https://example.test/v1",
        apiKey: "temporary-secret",
        seedModels: ["chat-seed"],
      }),
    ).toEqual(["chat-seed", "chat-new"]);
    expect(
      new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("authorization"),
    ).toBe("Bearer temporary-secret");
    await expect(readFile(join(f.root, "profiles.json"))).rejects.toThrow();
  });
  it("keeps stored credentials with the provider while discovery can configure a disabled profile", async () => {
    const f = await fixture();
    const saved = await f.client.save({
      name: "Fixture",
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      apiKey: "stored-secret",
      defaultModel: "fixture",
      models: ["fixture"],
    });
    await f.client.setEnabled(saved.id, false);
    const fetcher = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(JSON.stringify({ data: [] })),
    );
    vi.stubGlobal("fetch", fetcher);
    await f.client.discover({
      profileId: saved.id,
      protocol: saved.protocol,
      baseUrl: saved.baseUrl,
      seedModels: [],
    });
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-api-key")).toBe("stored-secret");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(await f.client.resolve(saved.id)).not.toHaveProperty("apiKey");
    expect(await readFile(join(f.root, "profiles.json"), "utf8")).not.toContain(
      "stored-secret",
    );
  });
  it("selects the exact inference provider through its ordinary declared alias and maps the stream", async () => {
    const f = await fixture();
    const profile = await f.client.save({
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl: "https://fixture.invalid/v1",
      apiKey: "secret",
      headers: { "x-affinity": "{{sessionId}}" },
      models: ["fixture"],
      defaultModel: "fixture",
    });
    const fetcher = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(
          'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    vi.stubGlobal("fetch", fetcher);
    const selected = await f.client.resolveSelection({
      profileId: profile.id,
      model: "fixture",
      reasoningEffort: "none",
    });
    const handle = await f.ports.selectService!("modelInference", {
      provider: selected.provider.owner,
      service: selected.provider.service.id,
    });
    const adapter = modelInferenceAdapter(handle, selected.selection, {
      requestId: createHash("sha256").update("synthetic-session").digest("hex"),
    });
    const output = [];
    for await (const event of adapter.stream({
      messages: [{ id: "u", role: "user", content: "Hello", createdAt: "" }],
      tools: [],
      signal: new AbortController().signal,
    } as never))
      output.push(event);
    expect(output).toEqual(
      expect.arrayContaining([
        { type: "text-delta", text: "answer" },
        expect.objectContaining({ type: "completed" }),
      ]),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("x-affinity"),
    ).toMatch(/^[a-f0-9]{64}$/);
  });
  it("publishes CLI metadata from its real owner and withdraws removed connections", async () => {
    const f = await fixture();
    const cli = await f.enableCli();
    const saved = await cli.save({
      name: "CLI",
      adapterId: "codex",
      // Metadata publication must not depend on a locally installed CLI or its account.
      executable: join(f.root, "fixture-codex"),
      authentication: "cli",
      enabled: true,
      models: ["fixture"],
    });
    expect((await f.client.list()).map((profile) => profile.id)).toEqual([
      saved.id,
    ]);
    await cli.remove(saved.id);
    expect(await f.client.list()).toEqual([]);
  });
});
