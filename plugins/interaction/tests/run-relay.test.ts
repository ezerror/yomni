import { expect, it, vi } from "vitest";
import { RUN_QUESTIONS_CONTRACT } from "@yomni/contracts";
import type { ConversationRunInteraction } from "@yomni/contracts/plugin-conversation-runs";
import { activate } from "../src/index";
import { Questions } from "../src/questions";
import {
  agentToolsRuntime,
  builtOwnerSource,
} from "../../../tools/test-fixtures/agent-tools-runtime";
const scope = {
  projectId: "p",
  sessionId: "s",
  runId: "r",
  toolCallId: "call",
  signal: new AbortController().signal,
};
const host = {
  pluginId: "yomni.interaction",
  storagePath: "unused",
  signal: new AbortController().signal,
  grantedPermissions: new Set<never>(),
};
it("relays batch answers incrementally while preserving run scope and the original validator", async () => {
  const questions = new Questions(host);
  const result = questions.ask(
    {
      questions: [
        {
          id: "choice",
          title: "Choose",
          options: [
            { id: "a", title: "A" },
            { id: "b", title: "B" },
          ],
          allowOther: false,
          skippable: false,
        },
        { id: "text", title: "Details", freeText: true, skippable: false },
      ],
    },
    scope,
  );
  const requests = questions.relayList("p", "s", "r");
  expect(requests).toHaveLength(2);
  expect(questions.relayList("p", "s", "other")).toEqual([]);
  expect(() =>
    questions.relayRespond(
      "p",
      "s",
      "other",
      requests[0]!.id,
      "a",
      scope.signal,
    ),
  ).toThrow("run");
  expect(() =>
    questions.relayRespond(
      "p",
      "s",
      "r",
      requests[0]!.id,
      "forged",
      scope.signal,
    ),
  ).toThrow("available option");
  questions.relayRespond("p", "s", "r", requests[0]!.id, "b", scope.signal);
  expect(questions.relayList("p", "s", "r")).toHaveLength(1);
  questions.relayRespond(
    "p",
    "s",
    "r",
    requests[1]!.id,
    "User details",
    scope.signal,
  );
  expect(await result).toMatchObject({
    answered: true,
    responses: [{ selectedIds: ["b"] }, { otherText: "User details" }],
  });
  expect(questions.relayList("p", "s", "r")).toEqual([]);
});
it("includes question context and cancellation never supplies an answer", async () => {
  const questions = new Questions(host);
  const result = questions.ask(
    {
      questions: [
        {
          id: "decision",
          title: "Choose an option",
          options: [
            { id: "first", title: "First option" },
            { id: "second", title: "Second option" },
          ],
          skippable: false,
        },
      ],
    },
    scope,
    "Question background",
  );
  const request = questions.relayList("p", "s", "r")[0]!;
  expect(request.description).toBe("Question background");
  questions.relayRespond("p", "s", "r", request.id, false, scope.signal);
  expect(await result).toMatchObject({ cancelled: true, answered: false });
});

it("relays projectless questions through the public service only for the exact session and run", async () => {
  const fixture = await agentToolsRuntime({
    sources: [
      { ...builtOwnerSource("interaction"), load: async () => ({ activate }) },
    ],
    consumerPermissions: ["yomni.runs.interact"],
    consumes: { questions: { ...RUN_QUESTIONS_CONTRACT, autoBind: true } },
  });
  const signal = new AbortController().signal;
  const target = { sessionId: "independent", runId: "room-run" };
  const bound = { sessionId: target.sessionId, signal };
  const toolScope = { ...target, signal };
  const questions = fixture.host.services!.questions!;
  const executor = await fixture.client.openExecutor(toolScope);
  try {
    const result = executor.execute(
      {
        id: "asking-in-room",
        name: "ask_user_question",
        input: {
          questions: [{ id: "detail", title: "Which report?", freeText: true }],
        },
      },
      toolScope,
    );
    void result.catch(() => {});
    const pending = await vi.waitFor(async () => {
      const list = (await questions.call(
        "list",
        target,
        bound,
      )) as ConversationRunInteraction[];
      expect(list).toHaveLength(1);
      return list[0]!;
    });
    expect(pending).toMatchObject({ kind: "question", title: "Which report?" });
    await expect(questions.call("list", target, { signal })).rejects.toThrow();
    await expect(
      questions.call("list", target, { ...bound, sessionId: "wrong" }),
    ).rejects.toThrow();
    await expect(
      questions.call("list", { ...target, runId: "wrong" }, bound),
    ).resolves.toEqual([]);
    const project = { ...bound, projectId: "another-project" };
    await expect(questions.call("list", target, project)).resolves.toEqual([]);

    const response = { ...target, id: pending.id, value: "November inventory" };
    await expect(
      questions.call("respond", response, { ...bound, sessionId: "wrong" }),
    ).rejects.toThrow();
    await expect(
      questions.call("respond", { ...response, runId: "wrong" }, bound),
    ).rejects.toThrow();
    await expect(
      questions.call("respond", response, project),
    ).rejects.toThrow();
    await questions.call("respond", response, bound);
    expect(JSON.parse(await result)).toMatchObject({
      answered: true,
      responses: [{ questionId: "detail", otherText: "November inventory" }],
    });
    await expect(questions.call("list", target, bound)).resolves.toEqual([]);
  } finally {
    await executor.close();
    await fixture.close();
  }
});
