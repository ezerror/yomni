import { readPluginManifest } from "./fixtures/plugin-package";
import { it, expect, vi } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentPluginRuntime,
  ToolRegistry,
  ToolExecutor,
} from "../packages/agent-host/src/index";
import { parsePluginManifest } from "../packages/plugin-host/src/manifest";
import { backendCommandClient } from "../apps/desktop/src/main/plugins/commands/backend-command-client";
import { createRequire } from "node:module";
import type { PluginModule } from "@modera/contracts";
import { pluginPath } from "../tools/workspace-paths.mjs";
const interactionRoot = pluginPath("interaction");
const interactionManifest = readPluginManifest(interactionRoot);
const { activate: interaction } = createRequire(import.meta.url)(
  join(interactionRoot, interactionManifest.main),
) as PluginModule;
async function fixture() {
  const manifest = interactionManifest;
  const root = await mkdtemp(join(tmpdir(), "pal-validation-"));
  const tools = new ToolRegistry();
  const account = new AbortController();
  const runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async () => root,
  );
  runtime.add({
    manifest: parsePluginManifest(manifest),
    load: async () => ({
      activate: (host) =>
        interaction({
          ...host,
          command: backendCommandClient({
            owner: manifest.id,
            activation: host.signal,
            registry: runtime.commands,
            current: () => tools.currentContext(),
            scope: (projectId) => runtime.scopeSignal(manifest.id, projectId),
            account: () => account.signal,
            bindOperation() {},
          }),
        }),
    }),
  });
  await runtime.reconcile(new Set([manifest.id]));
  return {
    runtime,
    tools,
    async close() {
      await runtime.close();
      account.abort();
      await rm(root, { recursive: true, force: true });
    },
  };
}
const context = {
  projectId: "p",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
};
it("real backend command binding keeps a question pending and accepts only its bound response", async () => {
  const f = await fixture();
  try {
    expect(f.runtime.available(interactionManifest.id)).toBe(true);
    const executor = new ToolExecutor(f.tools, async () => true, new Set());
    const input = {
      questions: [{ id: "q", title: "Choose", options: ["A", "B"] }],
    };
    const result = executor.execute(
      { id: "question", name: "ask_user_question", input },
      context,
    );
    let returned: string | undefined;
    void result.then((value) => (returned = value));
    await vi.waitFor(() => {
      if (returned) throw new Error("Unexpected tool completion: " + returned);
      expect(executor.activeCall("s", "question")).toBeTruthy();
    });
    const request = {
      id: "pal.interaction.result",
      sessionId: "s",
      toolCallId: "question",
      locale: "en",
      tool: { name: "ask_user_question", input },
    };
    const allowed = [
      "pal.interaction.presentation.read",
      "pal.interaction.presentation.respond",
    ] as const;
    const snapshot: any = await f.runtime.commands.executeBound(
      interactionManifest.id,
      allowed[0],
      {},
      context,
      request,
      allowed,
    );
    expect(snapshot.question.questions[0].title).toBe("Choose");
    const payload = {
      action: "answer",
      value: JSON.stringify({
        answers: {
          q: { questionId: "q", selectedIds: ["o-0"], otherText: "" },
        },
      }),
    };
    await expect(
      f.runtime.commands.executeBound(
        interactionManifest.id,
        allowed[1],
        payload,
        { ...context, sessionId: "other" },
        request,
        allowed,
      ),
    ).rejects.toThrow();
    await f.runtime.commands.executeBound(
      interactionManifest.id,
      allowed[1],
      payload,
      context,
      request,
      allowed,
    );
    expect(JSON.parse(await result)).toMatchObject({
      answered: true,
      answers: ["A"],
    });
  } finally {
    await f.close();
  }
});
it("real backend command binding keeps plan approval pending until explicit approval", async () => {
  const f = await fixture();
  try {
    const executor = new ToolExecutor(f.tools, async () => true, new Set());
    const input = { plan: "Inspect and modify" };
    const result = executor.execute(
      { id: "plan", name: "approve_plan", input },
      context,
    );
    let returned: string | undefined;
    void result.then((value) => (returned = value));
    await vi.waitFor(() => {
      if (returned) throw new Error("Unexpected tool completion: " + returned);
      expect(executor.activeCall("s", "plan")).toBeTruthy();
    });
    const request = {
      id: "pal.interaction.result",
      sessionId: "s",
      toolCallId: "plan",
      locale: "en",
      tool: { name: "approve_plan", input },
    };
    await f.runtime.commands.executeBound(
      interactionManifest.id,
      "pal.interaction.presentation.respond",
      { action: "approve" },
      context,
      request,
      ["pal.interaction.presentation.respond"],
    );
    expect(JSON.parse(await result)).toMatchObject({ approved: true });
  } finally {
    await f.close();
  }
});
it("isolates concurrent call identities and cancels only the originating wait", async () => {
  const f = await fixture();
  const source = new AbortController();
  try {
    const executor = new ToolExecutor(f.tools, async () => true, new Set());
    const input = {
      questions: [{ id: "q", title: "Choose", options: ["A", "B"] }],
    };
    const first = executor.execute(
      { id: "first", name: "ask_user_question", input },
      { ...context, signal: source.signal, toolCallId: "untrusted" },
    );
    const second = executor.execute(
      { id: "second", name: "ask_user_question", input },
      context,
    );
    const allowed = [
      "pal.interaction.presentation.read",
      "pal.interaction.presentation.respond",
    ] as const;
    const request = (id: string) => ({
      id: "pal.interaction.result",
      sessionId: "s",
      toolCallId: id,
      locale: "en",
      tool: { name: "ask_user_question", input },
    });
    await vi.waitFor(async () => {
      for (const id of ["first", "second"]) {
        const snapshot: any = await f.runtime.commands.executeBound(
          interactionManifest.id,
          allowed[0],
          {},
          context,
          request(id),
          allowed,
        );
        expect(snapshot.question.questions[0].title).toBe("Choose");
      }
    });
    source.abort(new Error("Source closed"));
    expect(await first).toMatch(/Source closed|cancelled/);
    await expect(
      f.runtime.commands.executeBound(
        interactionManifest.id,
        allowed[1],
        {
          action: "answer",
          value: JSON.stringify({
            answers: {
              q: { questionId: "q", selectedIds: ["o-0"], otherText: "" },
            },
          }),
        },
        context,
        request("first"),
        allowed,
      ),
    ).rejects.toThrow();
    expect(executor.activeCall("s", "second")).toBeTruthy();
    await f.runtime.commands.executeBound(
      interactionManifest.id,
      allowed[1],
      {
        action: "answer",
        value: JSON.stringify({
          answers: {
            q: { questionId: "q", selectedIds: ["o-1"], otherText: "" },
          },
        }),
      },
      context,
      request("second"),
      allowed,
    );
    expect(JSON.parse(await second)).toMatchObject({
      answered: true,
      answers: ["B"],
    });
    expect(f.tools.currentContext()).toBeUndefined();
    expect(context).not.toHaveProperty("toolCallId");
  } finally {
    source.abort();
    await f.close();
  }
});
