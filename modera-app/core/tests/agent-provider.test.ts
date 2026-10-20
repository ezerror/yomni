import { pluginPath, examplePath } from "../tools/workspace-paths.mjs";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_RUNTIME_CONTRACT,
  ModelLimitError,
  ModelStreamInterruptedError,
  type AgentEvent,
  type AgentRuntimeDependencies,
  type ModelRequest,
  type RunId,
  type ServiceBinding,
  type SessionId,
} from "@modera/contracts";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ToolRegistry, serviceAgentFactory } from "@modera/agent-host";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

const input = (): ModelRequest => ({
  sessionId: "session" as SessionId,
  runId: "run" as RunId,
  projectId: "project",
  messages: [],
  tools: [],
  signal: new AbortController().signal,
});
const defaultBinding = {
  provider: "pal.default-agent",
  service: "pal.default-agent.runtime",
};

async function harness() {
  const enabled = new Set(["pal.default-agent"]);
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    (id) => enabled.has(id),
    async () => "",
  );
  runtime.add(await localPluginSource(pluginPath("default-agent")));
  await runtime.reconcile(enabled);
  expect(runtime.list()[0]?.state).toBe("active");
  let selection: ServiceBinding | undefined = defaultBinding;
  const factory = serviceAgentFactory(runtime.services, () => selection);
  return {
    runtime,
    enabled,
    factory,
    select: (binding?: ServiceBinding) => {
      selection = binding;
    },
  };
}

async function drain(source: AsyncIterable<AgentEvent>) {
  const result: AgentEvent[] = [];
  for await (const event of source) result.push(event);
  return result;
}

it("uses the independently built default provider and recognizes cross-bundle recovery errors", async () => {
  const { runtime, factory } = await harness();
  let attempts = 0;
  try {
    const events = await drain(
      factory({
        model: {
          async *stream() {
            if (++attempts === 1) {
              yield { type: "text-delta", text: "partial" };
              throw new ModelStreamInterruptedError("text-partial", "cut");
            }
            yield { type: "text-delta", text: " done" };
            yield { type: "completed" };
          },
        },
      }).run(input()),
    );
    expect(attempts).toBe(2);
    expect(events.at(-1)?.type).toBe("completed");
  } finally {
    await runtime.close();
  }
});

it("pins a running provider and supports a second loop by changing only the binding", async () => {
  const h = await harness();
  const root = await mkdtemp(join(tmpdir(), "modera-agent-provider-"));
  try {
    const example = join(root, "example");
    await mkdir(example);
    for (const path of ["plugin.json", "package.json", "src"]) {
      await cp(
        join(examplePath("pass-through-agent"), path),
        join(example, path),
        { recursive: true },
      );
    }
    // This service test admits the legacy example explicitly; it does not migrate its source.
    const manifestPath = join(example, "plugin.json");
    const exampleManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(
      manifestPath,
      JSON.stringify({ ...exampleManifest, declarations: {} }),
    );
    // Supply only the published contracts; the fixture must not depend on an
    // npm install or resolve SDK sources through the host workspace.
    const contracts = join(example, "node_modules/@modera/contracts");
    await mkdir(contracts, { recursive: true });
    await cp(resolve("core/packages/contracts/dist"), join(contracts, "dist"), {
      recursive: true,
    });
    await cp(
      resolve("core/packages/contracts/package.json"),
      join(contracts, "package.json"),
    );
    await buildPlugin(example);
    h.runtime.add(await localPluginSource(example));
    h.enabled.add("example.pass-through-agent");
    await h.runtime.reconcile(h.enabled);
    expect(
      h.runtime
        .list()
        .find((plugin) => plugin.manifest.id === "example.pass-through-agent")
        ?.state,
    ).toBe("active");
    const dependencies: AgentRuntimeDependencies = {
      model: {
        async *stream(request) {
          yield {
            type: "text-delta",
            text: request.messages.some((message) => message.role === "system")
              ? "default"
              : "alternative",
          };
          yield { type: "completed" };
        },
      },
    };
    const running = h
      .factory(dependencies)
      .run(input())
      [Symbol.asyncIterator]();
    await running.next();
    h.select({
      provider: "example.pass-through-agent",
      service: "example.pass-through-agent.runtime",
    });
    const next = await drain(h.factory(dependencies).run(input()));
    expect(next[0]).toEqual({ type: "text-delta", text: "alternative" });
    const previous: AgentEvent[] = [];
    for (;;) {
      const event = await running.next();
      if (event.done) break;
      previous.push(event.value);
    }
    expect(
      previous.some(
        (event) => event.type === "text-delta" && event.text === "default",
      ),
    ).toBe(true);
  } finally {
    await h.runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["tool-round-prepared", "tool-started"] as const)(
  "revokes an active provider at %s without executing a tool",
  async (boundary) => {
    const h = await harness();
    const execute = vi.fn(async () => "result");
    const source = h
      .factory({
        executor: {
          definitions: () => [],
          title: (name) => name,
          completedCall: () => undefined,
          execute,
        },
        model: {
          async *stream() {
            yield { type: "tool-call", id: "call", name: "test", input: {} };
            yield { type: "completed" };
          },
        },
      })
      .run(input())
      [Symbol.asyncIterator]();
    try {
      for (;;) {
        const event = await source.next();
        expect(event.done).toBe(false);
        if (event.value.type === boundary) break;
      }
      h.enabled.clear();
      await h.runtime.reconcile(h.enabled);
      await expect(source.next()).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await h.runtime.close();
    }
  },
);

it("fails explicitly without a selected or enabled Agent while management remains available", async () => {
  const h = await harness();
  try {
    h.select();
    await expect(
      drain(h.factory({ model: { async *stream() {} } }).run(input())),
    ).rejects.toThrow("AGENT_UNAVAILABLE");
    h.select(defaultBinding);
    h.enabled.clear();
    await h.runtime.reconcile(h.enabled);
    await expect(
      drain(h.factory({ model: { async *stream() {} } }).run(input())),
    ).rejects.toThrow();
    expect(h.runtime.list()[0]?.state).toBe("inactive");
  } finally {
    await h.runtime.close();
  }
});

it("does not classify arbitrary same-name errors as protocol errors", () => {
  expect(
    { name: "ModelLimitError", kind: "context", message: "wrong" } instanceof
      ModelLimitError,
  ).toBe(false);
});

it("cancels an outstanding model pull when its provider is removed", async () => {
  const h = await harness();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let modelSignal: AbortSignal | undefined;
  const stream = h
    .factory({
      model: {
        async *stream(request) {
          modelSignal = request.signal;
          started();
          await new Promise<void>((_, reject) =>
            request.signal.addEventListener(
              "abort",
              () => reject(request.signal.reason),
              { once: true },
            ),
          );
        },
      },
    })
    .run(input())
    [Symbol.asyncIterator]();
  try {
    // First event reports context usage; the following pull enters the provider.
    await stream.next();
    const pending = expect(stream.next()).rejects.toThrow();
    await ready;
    await h.runtime.remove(defaultBinding.provider);
    await pending;
    expect(modelSignal?.aborted).toBe(true);
  } finally {
    await stream.return?.();
    await h.runtime.close();
  }
});
