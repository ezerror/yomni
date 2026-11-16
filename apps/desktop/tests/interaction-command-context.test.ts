import { it, expect, vi } from "vitest";
import { readPluginManifest } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";
import {
  agentToolsRuntime,
  packagedOwnerSource,
} from "../../../tools/test-fixtures/agent-tools-runtime";
const interactionRoot = pluginPath("interaction");
const interactionManifest = readPluginManifest(interactionRoot);

async function fixture() {
  return agentToolsRuntime({
    sources: [packagedOwnerSource(interactionRoot)],
    toolsSource: packagedOwnerSource(pluginPath("agent-tools")),
  });
}
const context = {
  projectId: "p",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
};
it("public tool execution keeps a question pending and accepts only its bound presentation response", async () => {
  const f = await fixture();
  const executor = await f.client.openExecutor(context);
  try {
    expect(f.runtime.available(interactionManifest.id)).toBe(true);
    const input = {
      questions: [{ id: "q", title: "Choose", options: ["A", "B"] }],
    };
    const result = executor.execute(
      { id: "question", name: "ask_user_question", input },
      context,
    );
    let returned: string | undefined;
    void result.then(
      (value) => (returned = value),
      () => {},
    );
    await vi.waitFor(() => {
      if (returned) throw new Error("Unexpected tool completion: " + returned);
      expect(executor.activeCall("s", "question")).toBeTruthy();
    });
    const request = {
      id: "yomni.interaction.result",
      sessionId: "s",
      toolCallId: "question",
      locale: "en",
      tool: { name: "ask_user_question", input },
    };
    const allowed = [
      "yomni.interaction.presentation.read",
      "yomni.interaction.presentation.respond",
    ] as const;
    let snapshot: any;
    await vi.waitFor(async () => {
      snapshot = await f.runtime.commands.executeBound(
        interactionManifest.id,
        allowed[0],
        {},
        context,
        request,
        allowed,
      );
      expect(snapshot.question.questions[0].title).toBe("Choose");
    });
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
    await executor.close();
    await f.close();
  }
});

it("isolates concurrent call identities and cancels only the originating wait", async () => {
  const f = await fixture();
  const source = new AbortController();
  const executor = await f.client.openExecutor(context);
  try {
    const input = {
      questions: [{ id: "q", title: "Choose", options: ["A", "B"] }],
    };
    const first = executor.execute(
      { id: "first", name: "ask_user_question", input },
      { ...context, signal: source.signal, toolCallId: "untrusted" },
    );
    const firstCancelled = expect(first).rejects.toThrow(
      /Source closed|cancelled/,
    );
    const second = executor.execute(
      { id: "second", name: "ask_user_question", input },
      context,
    );
    void second.catch(() => {});
    const allowed = [
      "yomni.interaction.presentation.read",
      "yomni.interaction.presentation.respond",
    ] as const;
    const request = (id: string) => ({
      id: "yomni.interaction.result",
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
    await firstCancelled;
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
    expect(
      f.runtime.currentServiceCall(interactionManifest.id),
    ).toBeUndefined();
    expect(context).not.toHaveProperty("toolCallId");
  } finally {
    source.abort();
    await executor.close();
    await f.close();
  }
});
