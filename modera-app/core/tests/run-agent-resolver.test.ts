import { describe, expect, it, vi } from "vitest";
import type { AgentRuntime, RunId, StartRunInput } from "@modera/contracts";
import { RunAgentResolver } from "../apps/desktop/src/main/services/run-agent-resolver";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";

const runId = "run" as RunId;
const input = {
  sessionId: "session",
  projectId: "project",
  content: "hello",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium",
  },
} as StartRunInput;
const runtime = { async *run() {} } satisfies AgentRuntime;

describe("RunAgentResolver", () => {
  it("skips change capture only for known read tools without write or command permissions", () => {
    const definitions = [
      {
        id: "read",
        concurrency: "independent-read",
        requiredPermissions: ["pal.fs.read"],
      },
      {
        id: "write",
        concurrency: "independent-read",
        requiredPermissions: ["pal.fs.write"],
      },
      {
        id: "command",
        concurrency: "independent-read",
        requiredPermissions: ["pal.process.spawn"],
      },
      { id: "question", executionKind: "interaction", requiredPermissions: [] },
      { id: "delegate", requiredPermissions: [] },
      { id: "web_search", requiredPermissions: ["pal.network.fetch"] },
      { id: "notify", requiredPermissions: ["pal.notifications.show"] },
    ];
    const resolver = new RunAgentResolver(
      undefined,
      vi.fn() as never,
      vi.fn() as never,
      undefined,
      undefined,
      undefined,
      {
        definitions: () => definitions,
        hasWorkspaceEffects: () => undefined,
      } as never,
    );
    const context = {
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(resolver.isReadOnlyTool("read", context)).toBe(true);
    expect(resolver.isReadOnlyTool("question", context)).toBe(true);
    for (const name of ["write", "command", "delegate", "unknown"])
      expect(resolver.isReadOnlyTool(name, context)).toBe(false);
    for (const name of ["read", "question", "delegate", "web-search", "notify"])
      expect(resolver.requiresWorkspaceCapture(name, context)).toBe(false);
    for (const name of ["write", "command", "unknown"])
      expect(resolver.requiresWorkspaceCapture(name, context)).toBe(true);
  });
  it("uses the external runtime without constructing a second in-process Agent", async () => {
    const external = vi.fn(async () => runtime);
    const createAgent = vi.fn(() => runtime);
    const createAdapter = vi.fn();
    const resolver = new RunAgentResolver(
      { runtime: external } as never,
      createAgent,
      createAdapter as never,
    );
    const profile = { id: "profile", connection: { kind: "agent" } } as never;
    expect(await resolver.resolve(profile, input, runId, async () => [])).toBe(
      runtime,
    );
    expect(external).toHaveBeenCalledWith("profile", input);
    expect(createAgent).not.toHaveBeenCalled();
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it("composes the configured provider with its model and live input port", async () => {
    const createAgent = vi.fn(() => runtime);
    const adapter = { async *stream() {} };
    const createAdapter = vi.fn(() => adapter);
    const takeInput = vi.fn(async () => []);
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      createAdapter as never,
    );
    const profile = { id: "profile", models: ["model"] } as never;
    expect(await resolver.resolve(profile, input, runId, takeInput)).toBe(
      runtime,
    );
    expect(createAdapter).toHaveBeenCalledWith(profile, input);
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ model: adapter, takeInput }),
    );
  });

  it("does not silently route an external Agent profile through an API model", async () => {
    const createAgent = vi.fn(() => runtime);
    const createAdapter = vi.fn();
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      createAdapter as never,
    );
    const failure = await resolver
      .resolve(
        { id: "profile", connection: { kind: "agent" } } as never,
        input,
        runId,
        async () => [],
      )
      .catch((error) => error);
    expect(failure).toBeInstanceOf(HostError);
    expect(failure).toMatchObject({
      code: "CONNECTION_FAILED",
      source: "run-agent",
    });
    expect(createAgent).not.toHaveBeenCalled();
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it("fails closed for an unrecognized connection kind", async () => {
    const createAgent = vi.fn(() => runtime);
    const createAdapter = vi.fn();
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      createAdapter as never,
    );
    await expect(
      resolver.resolve(
        { id: "profile", connection: { kind: "future" } } as never,
        input,
        runId,
        async () => [],
      ),
    ).rejects.toMatchObject({ code: "INVALID_STATE", source: "run-agent" });
    expect(createAgent).not.toHaveBeenCalled();
    expect(createAdapter).not.toHaveBeenCalled();
  });
});
