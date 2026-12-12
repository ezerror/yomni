import { expect, it, vi } from "vitest";
import { normalizeQuestion, Questions } from "../src/questions";

const context = {
  sessionId: "chat",
  projectId: "project",
  runId: "run",
  signal: new AbortController().signal,
};
const host = {
  pluginId: "yomni.interaction",
  storagePath: "unused",
  signal: new AbortController().signal,
  grantedPermissions: new Set<never>(),
};
const batch = {
  questions: [
    {
      id: "choice",
      title: "Choose",
      options: [
        { id: "a", title: "A", description: "Fast" },
        { id: "b", title: "B" },
      ],
      multiSelect: true,
      allowOther: false,
      skippable: false,
    },
    { id: "text", title: "Details", freeText: true, skippable: false },
    { id: "optional", title: "Optional", options: ["Yes", "No"] },
  ],
};
const answers = {
  choice: { questionId: "choice", selectedIds: ["a", "b"] },
  text: { questionId: "text", selectedIds: [], otherText: "Details from user" },
  optional: { questionId: "optional", selectedIds: [], skipped: true },
};

it("restores the pending question and accepts only one answer across its two UI entry points", async () => {
  let waiting: Record<string, unknown> | undefined;
  let chosen: unknown;
  const binding = {
    call: vi.fn(async (method: string, input: Record<string, unknown>) => {
      if (method === "park")
        return (waiting ??= { ...input, source: host.pluginId });
      if (chosen !== undefined) return false;
      chosen = input.decision;
      return true;
    }),
  };
  const source = { ...host, services: { runToolWait: binding as never } };
  const first = new Questions(source);
  const controller = new AbortController();
  const original = {
    ...context,
    toolCallId: "restored",
    signal: controller.signal,
  };
  const pending = first.ask(batch, original);
  await vi.waitFor(() => expect(first.requests()).toHaveLength(1));
  const originalKey = first.requests()[0]?.input.key;
  controller.abort();
  expect((await pending).cancelled).toBe(true);
  expect(chosen).toBeUndefined();

  const restored = new Questions(source);
  const reopened = { ...context, toolCallId: original.toolCallId };
  const answer = restored.ask(batch, reopened);
  await vi.waitFor(() => expect(restored.requests()).toHaveLength(1));
  expect(restored.requests()[0]?.input.key).toBe(originalKey);
  const legacy = { ...reopened, runId: "user-interface" };
  const legacyPresentation = restored.presentationContext(
    reopened.toolCallId,
    legacy,
  );
  expect(legacyPresentation.runId).toBe(legacy.runId);
  expect(() =>
    restored.respond(reopened.toolCallId, undefined, legacyPresentation, true),
  ).toThrow("no longer pending");
  const value = JSON.stringify({ answers });
  const settled = await Promise.allSettled([
    restored.respond(reopened.toolCallId, value, reopened),
    restored.respondRequest(
      { id: reopened.toolCallId, runId: reopened.runId, value: null },
      reopened as never,
    ),
  ]);
  expect(settled.map((result) => result.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(await answer).toMatchObject({ answered: true, cancelled: false });
  expect(chosen).toMatchObject({ type: "answer", answer: { answered: true } });
});

it("Inbox keeps repeated tool IDs in separate conversations and rejects an outdated run", async () => {
  const questions = new Questions(host);
  const first = { ...context, toolCallId: "same-call" };
  const second = {
    ...context,
    sessionId: "another-chat",
    runId: "another-run",
    toolCallId: "same-call",
  };
  const one = questions.ask(batch, first);
  const two = questions.ask(batch, second);
  const requests = questions.requests();
  expect(new Set(requests.map((item) => item.input.key)).size).toBe(2);
  expect(() =>
    questions.respondRequest(
      { id: "same-call", runId: "old-run", value: null },
      first as never,
    ),
  ).toThrow("pending");
  questions.respondRequest(
    { id: "same-call", runId: first.runId, value: JSON.stringify({ answers }) },
    first as never,
  );
  expect((await one).answered).toBe(true);
  expect(questions.requests()).toHaveLength(1);
  questions.respondRequest(
    { id: "same-call", runId: second.runId, value: null },
    second as never,
  );
  expect((await two).cancelled).toBe(true);
});

it("keeps a batch pending until every answer is valid and returns stable identities", async () => {
  const questions = new Questions(host);
  let settled = false;
  const pending = questions
    .ask(batch, { ...context, toolCallId: "batch" })
    .then((answer) => {
      settled = true;
      return answer;
    });
  const respond = (input: unknown, ctx = context) =>
    questions.respond("batch", JSON.stringify({ answers: input }), ctx);
  expect(() => respond({ choice: answers.choice })).toThrow("every question");
  expect(() =>
    respond({ ...answers, text: { ...answers.text, otherText: "" } }),
  ).toThrow("required");
  expect(() =>
    respond({ ...answers, choice: { ...answers.choice, otherText: "no" } }),
  ).toThrow("not allowed");
  expect(() =>
    respond({
      ...answers,
      choice: { ...answers.choice, selectedIds: [], skipped: true },
    }),
  ).toThrow("cannot be skipped");
  expect(() =>
    respond({
      ...answers,
      choice: { ...answers.choice, selectedIds: ["forged"] },
    }),
  ).toThrow("selected options");
  expect(() => respond(answers, { ...context, projectId: "other" })).toThrow(
    "pending",
  );
  expect(settled).toBe(false);
  respond(answers);
  expect(await pending).toMatchObject({
    answered: true,
    cancelled: false,
    responses: [
      {
        questionId: "choice",
        selectedIds: ["a", "b"],
        selectedOptions: ["A", "B"],
        skipped: false,
      },
      { questionId: "text", otherText: "Details from user", skipped: false },
      { questionId: "optional", skipped: true },
    ],
  });
  expect(() => respond(answers)).toThrow("pending");
});
it("distinguishes all skipped questions from cancelling the flow", async () => {
  const questions = new Questions(host);
  const pending = questions.ask(
    { questions: [{ title: "Optional" }] },
    { ...context, toolCallId: "skip" },
  );
  questions.respond(
    "skip",
    JSON.stringify({
      answers: { "q-0": { questionId: "q-0", selectedIds: [], skipped: true } },
    }),
    context,
  );
  expect(await pending).toMatchObject({
    answered: false,
    cancelled: false,
    responses: [{ skipped: true }],
  });
  const controller = new AbortController();
  const cancelled = questions.ask(batch, {
    ...context,
    toolCallId: "abort",
    signal: controller.signal,
  });
  controller.abort();
  expect(await cancelled).toMatchObject({ answered: false, cancelled: true });
});
it("validates question IDs, option IDs, field types and single choice", async () => {
  expect(() => normalizeQuestion({ questions: [] })).toThrow();
  expect(() =>
    normalizeQuestion({
      questions: [
        { id: "x", title: "A" },
        { id: "x", title: "B" },
      ],
    }),
  ).toThrow("Duplicate question");
  expect(() =>
    normalizeQuestion({
      questions: [
        {
          title: "A",
          options: [
            { id: "x", title: "A" },
            { id: "x", title: "B" },
          ],
        },
      ],
    }),
  ).toThrow("Duplicate option");
  expect(() =>
    normalizeQuestion({ questions: [{ title: "A", skippable: "false" }] }),
  ).toThrow("skippable");
  const questions = new Questions(host);
  const pending = questions.ask(
    { questions: [{ title: "Choose", options: ["A", "B"] }] },
    { ...context, toolCallId: "single" },
  );
  expect(() =>
    questions.respond(
      "single",
      JSON.stringify({
        answers: { "q-0": { questionId: "q-0", selectedIds: ["o-0", "o-1"] } },
      }),
      context,
    ),
  ).toThrow("one option");
  questions.respond("single", undefined, context, true);
  await pending;
});

it("rejects the retired single-question format and mixed inputs", async () => {
  for (const input of [
    { question: "Old format", options: ["A"], multiple: false },
    { questions: [{ title: "New format" }], question: "Old format" },
  ]) {
    expect(() => normalizeQuestion(input)).toThrow("questions array");
    await expect(
      new Questions(host).ask(input, { ...context, toolCallId: "legacy" }),
    ).rejects.toThrow("questions array");
  }
});

it("binds imported files to individual answers and rejects IDs from other drafts", async () => {
  const files = [{id:"159e57fe-311a-4b82-a650-7deec87c2424", name:"first.txt", mimeType:"text/plain",size:5},
    {id:"b58de834-436f-4e30-a4ae-8dd412c75332", name:"second.png",mimeType:"image/png",size:9}];
  const remove = vi.fn(async () => {});
  const imports = vi.fn(async (_method, input:{paths:string[]}) => input.paths.map(p => files.find(f => f.name === p)!));
  const source = new Questions({...host, grantedPermissions:new Set(["yomni.fs.read","yomni.fs.write"]),
    services:{attachmentImports:{call:imports} as never,attachmentContent:{call:remove} as never}});
  const run = {...context,toolCallId:"files"};
  const pending = source.ask(batch,run);
  const [first, second, third] = source.snapshot(run.toolCallId,run)!.question.questions;
  expect(first.attachmentDraftId).toBeUndefined();
  const [a] = await source.pickFiles(second.attachmentDraftId!,async () => ["first.txt"]);
  expect(source.draft(second.attachmentDraftId!)).toMatchObject({attachments:[a]});
  source.draft(second.attachmentDraftId!, {questionId:second.id,selectedIds:[], otherText:"Started in the Inbox",attachments:[a]});
  const reopenedToken = source.relayList(run.projectId, run.sessionId, run.runId).find(i => i.questions?.[0]?.id === second.id)?.questions?.[0]?.attachmentDraftId;
  expect(source.draft(reopenedToken!)).toMatchObject({otherText:"Started in the Inbox",attachments:[a]});
  const [b] = await source.pickFiles(third.attachmentDraftId!,async () => ["second.png"]);
  const submitted = {...answers, text:{questionId:"text",selectedIds:[],attachments:[a]},
    optional:{questionId:"optional",selectedIds:[],otherText:"See screenshot",attachments:[b]}};
  expect(() => source.respond("files",JSON.stringify({answers:{...submitted,text:{...submitted.text,attachments:[b]}}}),run)).toThrow(/this question/);
  // A group interaction exposes a single question from the original batch on each surface.
  for (const entry of [first,second,third]) {
    const relay = source.relayList(run.projectId,run.sessionId,run.runId).find(q=>q.questions?.[0]?.id===entry.id)!;
    await source.relayRespond(run.projectId,run.sessionId,run.runId,relay.id,JSON.stringify({answers:{[entry.id]:submitted[entry.id as keyof typeof submitted]}}),run.signal);
  }
  const answer = await pending;
  expect(answer.responses.map(q=>q.attachments ?? [])).toEqual([[],[a],[b]]);
  expect(answer.responses[1].otherText).toBe("");
  expect(source.snapshot("files",run)?.answer).toEqual(answer);
  expect(remove).not.toHaveBeenCalled();
  await expect(source.pickFiles(second.attachmentDraftId!,async () => ["second.png"])).rejects.toThrow(/ended/);
  const run2 = {...run,toolCallId:"cancel-files"};
  const cancelled = source.ask(batch,run2);
  const draft = source.snapshot(run2.toolCallId,run2)!.question.questions[1].attachmentDraftId!;
  await source.pickFiles(draft,async()=>["first.txt"]);
  await source.respond(run2.toolCallId,undefined,run2,true);
  expect((await cancelled).cancelled).toBe(true);
  expect(remove).toHaveBeenCalledWith("remove",{ids:[a.id]},expect.anything());
});
