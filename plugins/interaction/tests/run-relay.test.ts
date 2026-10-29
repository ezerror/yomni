import { expect, it } from "vitest";
import { Questions } from "../src/questions";
const scope = {
  projectId: "p",
  sessionId: "s",
  runId: "r",
  toolCallId: "call",
  signal: new AbortController().signal,
};
const host = {
  pluginId: "pal.interaction",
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
it("includes the plan being approved and cancellation never grants approval", async () => {
  const questions = new Questions(host);
  const result = questions.ask(
    {
      questions: [
        {
          id: "plan",
          title: "Approve?",
          options: [
            { id: "approve", title: "Approve" },
            { id: "continue", title: "Keep planning" },
          ],
          skippable: false,
        },
      ],
    },
    scope,
    "Concrete plan contents",
  );
  const request = questions.relayList("p", "s", "r")[0]!;
  expect(request.description).toBe("Concrete plan contents");
  questions.relayRespond("p", "s", "r", request.id, false, scope.signal);
  expect(await result).toMatchObject({ cancelled: true, answered: false });
});
