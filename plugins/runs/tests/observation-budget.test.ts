import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import { ObservationBudgets } from "../src/observation-budget";
import { RUN_OBSERVATION_GENERATION } from "@yomni/contracts/run-execution";

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});
async function fixture(block = false) {
  const root = await mkdtemp(join(tmpdir(), "yomni-observation-budget-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  disposers.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unexpected observation fixture path");
    await rm(root, { recursive: true, force: true });
  });
  const budgets = new ObservationBudgets();
  const tickets = new Map<string, { close(): void }>();
  let generated = 0;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.budgets",
      name: "Observation budget protocol",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.models.generate"],
      declarations: {},
      provides: { "test.budgets.generation": RUN_OBSERVATION_GENERATION },
    }),
    load: async () => ({
      activate: async (host) => {
        host.lifetime.defer(() => budgets.close());
        return {
          services: {
            "test.budgets.generation": {
              ...RUN_OBSERVATION_GENERATION,
              methods: {
                generate: {
                  requiredPermissions: ["yomni.models.generate"],
                  call: (input, context) =>
                    budgets.generate(
                      input as { token: string; instructions: string },
                      context,
                    ),
                },
              },
            },
          },
        };
      },
    }),
  });
  let observer!: ServiceHandle, other!: ServiceHandle;
  for (const id of ["test.observer", "test.other"])
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: ["yomni.models.generate"],
        declarations: {},
        consumes: {
          generate: { ...RUN_OBSERVATION_GENERATION, autoBind: true },
        },
      }),
      load: async () => ({
        activate: async (host) => {
          if (id === "test.observer") observer = host.services!.generate!;
          else other = host.services!.generate!;
        },
      }),
    });
  await runtime.reconcile(
    new Set(["test.budgets", "test.observer", "test.other"]),
  );
  expect(runtime.list().map((entry) => entry.state)).toEqual([
    "active",
    "active",
    "active",
  ]);
  function open(signal = new AbortController().signal) {
    const ticket = budgets.open(
      "test.observer",
      { projectId: "project", sessionId: "conversation" },
      signal,
      async (_instructions, lifetime, usage) => {
        generated++;
        entered();
        if (block)
          await new Promise<void>((resolve) => {
            if (lifetime.aborted) resolve();
            else
              lifetime.addEventListener("abort", () => resolve(), {
                once: true,
              });
          });
        usage?.({ inputTokens: 1, outputTokens: 2 });
        return _instructions.length > 16000 ? _instructions : "observation";
      },
    );
    tickets.set(ticket.token, ticket);
    return ticket;
  }
  const scope = { projectId: "project", sessionId: "conversation" };
  return {
    runtime,
    observer,
    other,
    open,
    scope,
    generated: () => generated,
    started,
  };
}

it("binds generation to the real observer and conversation scope without call or text quotas", async () => {
  const h = await fixture();
  const ticket = h.open();
  const input = {
    token: ticket.token,
    instructions: "Summarize the supplied evidence",
  };
  await expect(h.other.call("generate", input, h.scope)).rejects.toThrow(
    "current enabled observer",
  );
  await expect(
    h.observer.call("generate", input, { ...h.scope, projectId: "other" }),
  ).rejects.toThrow("conversation scope");
  await expect(
    h.observer.call(
      "generate",
      { ...input, instructions: "x".repeat(16_001) },
      h.scope,
    ),
  ).resolves.toMatchObject({ text: "x".repeat(16_001) });
  expect(await h.observer.call("generate", input, h.scope)).toEqual({
    text: "observation",
    usage: { inputTokens: 1, outputTokens: 2 },
  });
  await expect(
    h.observer.call("generate", input, h.scope),
  ).resolves.toMatchObject({ text: "observation" });
  expect(h.generated()).toBe(3);
  ticket.close();
});

it("admits concurrent authorized generation within the live delivery", async () => {
  const h = await fixture();
  const ticket = h.open();
  const results = await Promise.allSettled([
    h.observer.call(
      "generate",
      { token: ticket.token, instructions: "first" },
      h.scope,
    ),
    h.observer.call(
      "generate",
      { token: ticket.token, instructions: "second" },
      h.scope,
    ),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(2);
  expect(h.generated()).toBe(2);
  ticket.close();
});

it("revokes in-flight generation and cannot replay a completed delivery's token", async () => {
  const h = await fixture(true);
  const ticket = h.open();
  const pending = h.observer.call(
    "generate",
    { token: ticket.token, instructions: "wait" },
    h.scope,
  );
  await h.started;
  ticket.close();
  await expect(pending).rejects.toThrow();
  await expect(
    h.observer.call(
      "generate",
      { token: ticket.token, instructions: "replay" },
      h.scope,
    ),
  ).rejects.toThrow("Request a new observation");
  await h.runtime.close();
  await expect(
    h.observer.call(
      "generate",
      { token: ticket.token, instructions: "old generation" },
      h.scope,
    ),
  ).rejects.toThrow();
});
